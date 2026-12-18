from __future__ import annotations

import re
import threading
import time
import urllib.error
import urllib.request

import pytest
from conftest import alert, payload, post
from test_pagerduty import PATH as PD_PATH
from test_pagerduty import SECRET, pd
from test_pagerduty import post as pd_post
from test_webhooks import DEFAULT_MAX_BODY, _raw_post

from ingest.metrics import REASONS

SOURCES = ("alertmanager", "grafana", "pagerduty")
KINDS = ("processed", "ignored", "failed")


def scrape(base: str) -> tuple[int, str, str]:
    with urllib.request.urlopen(base + "/metrics", timeout=5) as r:
        return r.status, r.headers["Content-Type"], r.read().decode()


def counts(base: str) -> dict[tuple[str, str], int]:
    out = {}
    for m in re.finditer(
        r'^ingest_alerts_(\w+)_total\{source="(\w+)"\} (\d+)$', scrape(base)[2], re.M
    ):
        out[(m[1], m[2])] = int(m[3])
    return out


def rejected_counts(base: str) -> dict[tuple[str, str], int]:
    return {
        (m[1], m[2]): int(m[3])
        for m in re.finditer(
            r'^ingest_webhooks_rejected_total\{source="(\w+)",reason="(\w+)"\} (\d+)$',
            scrape(base)[2],
            re.M,
        )
    }


def nonzero_rejected(base: str) -> dict[tuple[str, str], int]:
    return {k: v for k, v in rejected_counts(base).items() if v}


def nonzero(base: str) -> dict[tuple[str, str], int]:
    return {k: v for k, v in counts(base).items() if v}


def test_fresh_server_has_all_series_at_zero(ingest):
    status, ctype, text = scrape(ingest)
    assert status == 200
    assert ctype == "text/plain; version=0.0.4; charset=utf-8"
    assert counts(ingest) == {(k, s): 0 for k in KINDS for s in SOURCES}
    for k in KINDS:
        assert f"# TYPE ingest_alerts_{k}_total counter" in text
        assert f"# HELP ingest_alerts_{k}_total " in text
    assert rejected_counts(ingest) == {(s, r): 0 for s in SOURCES for r in REASONS}
    assert "# TYPE ingest_webhooks_rejected_total counter" in text
    assert "# HELP ingest_webhooks_rejected_total " in text


def test_processed_and_duplicate_ignored_per_source(ingest):
    assert post(ingest, "/webhooks/alertmanager", payload(alert()))[0] == 200
    assert post(ingest, "/webhooks/alertmanager", payload(alert()))[0] == 200
    assert post(ingest, "/webhooks/grafana", payload(alert("g1"))) == (
        200,
        {"processed": 1, "ignored": 0},
    )
    assert nonzero(ingest) == {
        ("processed", "alertmanager"): 1,
        ("ignored", "alertmanager"): 1,
        ("processed", "grafana"): 1,
    }


def test_resolved_unknown_fingerprint_is_ignored(ingest):
    assert post(ingest, "/webhooks/grafana", payload(alert("nope", "resolved")))[0] == 200
    assert nonzero(ingest) == {("ignored", "grafana"): 1}


def test_retryable_failure_counts_failed(ingest, fake):
    fake.fail_next(503)
    assert post(ingest, "/webhooks/alertmanager", payload(alert()))[0] == 502
    assert nonzero(ingest) == {("failed", "alertmanager"): 1}


def test_failed_description_note_still_counts_processed(ingest, fake):
    a = alert()
    a["annotations"]["description"] = "Disk /var is 95% full"
    fake.fail_next(None, 503)  # create ok, note fails retryably
    assert post(ingest, "/webhooks/alertmanager", payload(a)) == (
        200,
        {"processed": 1, "ignored": 0},
    )
    assert nonzero(ingest) == {("processed", "alertmanager"): 1}


def test_permanent_api_rejection_counts_ignored(make_ingest):
    base = make_ingest(default_service_id=99)  # unknown service: the API answers 400
    body = payload(alert(tidepool_service_id="x"))
    assert post(base, "/webhooks/alertmanager", body) == (200, {"processed": 0, "ignored": 1})
    assert nonzero(base) == {("ignored", "alertmanager"): 1}


@pytest.fixture
def pd_ingest(make_ingest):
    return make_ingest(pagerduty_secret=SECRET)


def test_pagerduty_unsupported_event_counts_ignored(pd_ingest):
    assert pd_post(pd_ingest, PD_PATH, pd("incident.annotated"))[0] == 202
    assert nonzero(pd_ingest) == {("ignored", "pagerduty"): 1}


def test_rejected_requests_counted_by_source_and_reason(pd_ingest):
    bad = {"X-PagerDuty-Signature": "v1=00"}
    assert pd_post(pd_ingest, PD_PATH, pd(), headers=bad)[0] == 401
    assert post(pd_ingest, "/webhooks/alertmanager", b"{nope", raw=True)[0] == 400
    assert nonzero_rejected(pd_ingest) == {
        ("pagerduty", "bad_signature"): 1,
        ("alertmanager", "invalid_json"): 1,
    }
    assert nonzero(pd_ingest) == {}


@pytest.mark.parametrize(
    ("source", "reason"),
    [
        ("pagerduty", "secret_unset"),
        ("pagerduty", "missing_signature"),
        ("pagerduty", "bad_signature"),
        ("grafana", "invalid_json"),
        ("alertmanager", "bad_shape"),
        ("pagerduty", "bad_shape"),
        ("grafana", "body_too_large"),
        ("alertmanager", "invalid_content_length"),
    ],
)
def test_each_rejection_reason_counts_once(make_ingest, source, reason):
    base = make_ingest(pagerduty_secret=None if reason == "secret_unset" else SECRET)
    path = f"/webhooks/{source}"
    if reason == "body_too_large":
        assert _raw_post(base, path, str(DEFAULT_MAX_BODY + 1))[0] == 413
    elif reason == "invalid_content_length":
        assert _raw_post(base, path, "-1")[0] == 400
    elif reason == "secret_unset":
        assert pd_post(base, PD_PATH, pd())[0] == 503
    elif reason == "missing_signature":
        assert pd_post(base, PD_PATH, pd(), headers={})[0] == 401
    elif reason == "bad_signature":
        assert pd_post(base, PD_PATH, pd(), headers={"X-PagerDuty-Signature": "v1=00"})[0] == 401
    elif source == "pagerduty":  # bad_shape, signed
        import hashlib
        import hmac

        sig = "v1=" + hmac.new(SECRET.encode(), b"{}", hashlib.sha256).hexdigest()
        h = {"X-PagerDuty-Signature": sig}
        assert post(base, PD_PATH, b"{}", raw=True, headers=h)[0] == 400
    elif reason == "invalid_json":
        assert post(base, path, b"{nope", raw=True)[0] == 400
    else:
        assert post(base, path, {})[0] == 400
    assert nonzero_rejected(base) == {(source, reason): 1}
    assert nonzero(base) == {}


def test_unknown_path_not_counted_as_rejected(ingest):
    assert post(ingest, "/webhooks/nope", {})[0] == 404
    assert nonzero_rejected(ingest) == {}


def test_post_metrics_is_405(ingest):
    assert post(ingest, "/metrics", {})[0] == 405


def test_server_exposes_metrics(fake, store):
    from ingest.config import Config
    from ingest.server import make_server
    from ingest.tidepool import TidepoolClient

    srv = make_server(Config(fake.url, 0, ":memory:", None), store, TidepoolClient(fake.url))
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
    try:
        srv.metrics.add("grafana", 2, 1, 0)
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        assert nonzero(base) == {("processed", "grafana"): 2, ("ignored", "grafana"): 1}
    finally:
        srv.shutdown()
        srv.server_close()


def test_metrics_is_not_cacheable(ingest):
    with urllib.request.urlopen(ingest + "/metrics", timeout=5) as r:
        assert (r.status, r.headers["Cache-Control"]) == (200, "no-store")


def test_metrics_request_is_logged(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    scrape(ingest)

    def logged() -> bool:
        return any(
            r.getMessage() == "http.request"
            and r.fields["path"] == "/metrics"  # type: ignore[attr-defined]
            and r.fields["status"] == 200  # type: ignore[attr-defined]
            for r in caplog.records
        )

    deadline = time.monotonic() + 2  # the line is written after the response is sent
    while not logged() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert logged()


def _request_logs(caplog, path="/metrics"):
    deadline = time.monotonic() + 2  # the line is written after the response is sent
    while time.monotonic() < deadline:
        found = [
            r
            for r in caplog.records
            if r.getMessage() == "http.request" and r.fields["path"] == path  # type: ignore[attr-defined]
        ]
        if found:
            return found[-1]
        time.sleep(0.01)
    raise AssertionError("no http.request line")


def _get_with_ua(base: str, ua: str | None) -> None:
    import http.client

    host, port = base.removeprefix("http://").split(":")
    conn = http.client.HTTPConnection(host, int(port), timeout=5)
    conn.putrequest("GET", "/metrics", skip_accept_encoding=True)
    if ua is not None:
        conn.putheader("User-Agent", ua)
    conn.endheaders()
    conn.getresponse().read()
    conn.close()


def test_request_log_has_user_agent(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    _get_with_ua(ingest, "probe/1.2")
    assert _request_logs(caplog).fields["user_agent"] == "probe/1.2"  # type: ignore[attr-defined]


def test_request_log_user_agent_null_when_absent(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    _get_with_ua(ingest, None)
    assert _request_logs(caplog).fields["user_agent"] is None  # type: ignore[attr-defined]


def test_request_log_user_agent_truncated(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    _get_with_ua(ingest, "x" * 500)
    assert _request_logs(caplog).fields["user_agent"] == "x" * 200  # type: ignore[attr-defined]


def test_get_unknown_path_still_404(ingest):
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(ingest + "/metricz", timeout=5)
    assert e.value.code == 404


def test_pagerduty_ack_counts_processed(pd_ingest, fake):
    body = pd(service={"summary": "API"})
    assert pd_post(pd_ingest, PD_PATH, body)[0] == 200
    assert pd_post(pd_ingest, PD_PATH, pd("incident.acknowledged"))[0] == 200
    assert nonzero(pd_ingest) == {("processed", "pagerduty"): 2}


def test_healthz_with_query_string_returns_200(ingest):
    with urllib.request.urlopen(ingest + "/healthz?x=1", timeout=5) as r:
        assert r.status == 200


def test_metrics_with_query_string_returns_200(ingest):
    with urllib.request.urlopen(ingest + "/metrics?x=1", timeout=5) as r:
        assert r.status == 200


def test_unknown_path_with_query_still_404(ingest):
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(ingest + "/nope?x=1", timeout=5)
    assert e.value.code == 404


def test_webhook_with_query_logs_path_without_query(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    post(ingest, "/webhooks/alertmanager?team=pay", payload(alert()))[0]

    def logged_path() -> bool:
        return any(
            r.getMessage() == "http.request"
            and r.fields["path"] == "/webhooks/alertmanager"  # type: ignore[attr-defined]
            and r.fields["status"] == 200  # type: ignore[attr-defined]
            for r in caplog.records
        )

    deadline = time.monotonic() + 2
    while not logged_path() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert logged_path()


def test_build_info_gauge(ingest):
    import ingest as pkg

    text = scrape(ingest)[2]
    assert "# HELP ingest_build_info " in text
    assert "# TYPE ingest_build_info gauge" in text
    line = f'ingest_build_info{{version="{pkg.__version__}"}} 1'
    assert line in text.splitlines()
    assert post(ingest, "/webhooks/alertmanager", payload(alert()))[0] == 200
    assert line in scrape(ingest)[2].splitlines()


def test_build_info_escapes_version():
    from ingest.metrics import Metrics

    out = Metrics(version='a"b\\c\nd').render()
    assert 'ingest_build_info{version="a\\"b\\\\c\\nd"} 1' in out.splitlines()
