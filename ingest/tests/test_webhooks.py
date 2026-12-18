from __future__ import annotations

import json
import socket
import urllib.error
import urllib.parse
import urllib.request

import pytest
from conftest import alert, payload, post

from ingest import __version__
from ingest.tidepool import TidepoolClient

AM = "/webhooks/alertmanager"
GF = "/webhooks/grafana"
PD = "/webhooks/pagerduty"
DEFAULT_MAX_BODY = 1024 * 1024


def test_alertmanager_opens_incident(ingest, fake, store):
    code, out = post(ingest, AM, payload(alert()))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    inc = fake.incidents[1]
    assert (inc["service_id"], inc["title"], inc["severity"]) == (1, "Latency is high", "SEV1")
    row = store.get("fp1")
    assert (row.incident_id, row.state, row.source) == (1, "open", "alertmanager")


def test_grafana_opens_incident(ingest, fake, store):
    code, out = post(ingest, GF, payload(alert("g1", severity="warning")))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["severity"] == "SEV3"
    assert store.get("g1").source == "grafana"


def test_duplicate_and_redelivery_are_idempotent(ingest, fake):
    body = payload(alert())
    post(ingest, AM, body)
    code, out = post(ingest, AM, body)
    assert (code, out) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1


RESOLVED_FP1 = {"body": "Resolved by Alertmanager alert fp1", "author": None}


def test_resolve_acks_first_then_resolves(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    code, out = post(ingest, AM, payload(alert(status="resolved")))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert fake.writes()[1:] == [
        ("POST", "/incidents/1/acknowledge"),
        ("POST", "/incidents/1/resolve"),
    ]
    assert fake.incidents[1]["status"] == "resolved"
    assert fake.incidents[1]["timeline"] == [RESOLVED_FP1]
    assert store.get("fp1").state == "resolved"


def test_resolve_sev4(ingest, fake):
    post(ingest, AM, payload(alert(severity="info")))
    assert post(ingest, AM, payload(alert(status="resolved")))[1]["processed"] == 1
    assert fake.incidents[1]["status"] == "resolved"
    assert fake.incidents[1]["timeline"] == [RESOLVED_FP1]


def test_grafana_resolve_note_names_grafana_and_derived_fingerprint(ingest, fake, caplog):
    a = alert(severity="warning")
    del a["fingerprint"]
    with caplog.at_level("WARNING", logger="ingest"):
        post(ingest, GF, payload(a))
    [fp] = [r.fields["fingerprint"] for r in caplog.records if r.getMessage().endswith("derived")]
    assert fp.startswith("derived:")
    assert post(ingest, GF, payload({**a, "status": "resolved"}))[1]["processed"] == 1
    assert fake.incidents[1]["timeline"] == [
        {"body": f"Resolved by Grafana alert {fp}", "author": None}
    ]


@pytest.mark.parametrize("char", ["x", "\U0001f525"])
def test_long_fingerprint_note_is_cut_to_the_api_limit(ingest, fake, store, char):
    fp = char * 1200
    post(ingest, AM, payload(alert(fp)))
    assert post(ingest, AM, payload(alert(fp, status="resolved")))[1]["processed"] == 1
    assert fake.incidents[1]["status"] == "resolved"
    assert store.get(fp).state == "resolved"
    [note] = fake.incidents[1]["timeline"]
    assert note["body"].startswith("Resolved by Alertmanager alert " + char * 10)
    assert note["body"].endswith(char + "\u2026")
    assert len(note["body"].encode("utf-16-le")) // 2 in (999, 1000)


def test_resolve_already_resolved_adds_no_note(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    fake.incidents[1]["status"] = "resolved"  # someone else closed it first
    assert post(ingest, AM, payload(alert(status="resolved")))[1]["processed"] == 1
    assert "timeline" not in fake.incidents[1]
    assert store.get("fp1").state == "resolved"


def test_duplicate_resolve_makes_no_call_and_adds_no_note(ingest, fake):
    post(ingest, AM, payload(alert()))
    post(ingest, AM, payload(alert(status="resolved")))
    n = len(fake.requests)
    assert post(ingest, AM, payload(alert(status="resolved")))[1] == {"processed": 0, "ignored": 1}
    assert len(fake.requests) == n
    assert fake.incidents[1]["timeline"] == [RESOLVED_FP1]


def test_resolve_unknown_fingerprint_ignored(ingest, fake):
    code, out = post(ingest, AM, payload(alert("nope", status="resolved")))
    assert (code, out) == (200, {"processed": 0, "ignored": 1})
    assert fake.requests == []


def test_reopen_after_resolve_creates_new_incident(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    post(ingest, AM, payload(alert(status="resolved")))
    code, out = post(ingest, AM, payload(alert()))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert len(fake.incidents) == 2
    row = store.get("fp1")
    assert (row.incident_id, row.state) == (2, "open")


def test_resolve_tolerates_already_acknowledged_and_resolved(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    fake.incidents[1]["status"] = "acknowledged"
    assert post(ingest, AM, payload(alert(status="resolved")))[1]["processed"] == 1
    post(ingest, AM, payload(alert("fp2")))
    fake.incidents[2]["status"] = "resolved"
    assert post(ingest, AM, payload(alert("fp2", status="resolved")))[1]["processed"] == 1
    assert store.get("fp2").state == "resolved"


def test_resolve_partial_failure_then_retry(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    fake.fail_next(None, 500)  # ack ok, resolve 500
    code, _ = post(ingest, AM, payload(alert(status="resolved")))
    assert code == 502
    assert store.get("fp1").state == "open"
    code, out = post(ingest, AM, payload(alert(status="resolved")))
    assert (code, out["processed"]) == (200, 1)
    assert store.get("fp1").state == "resolved"


def test_service_mapping_fallbacks(ingest, make_ingest, fake):
    a = alert("a", tidepool_service_id="2")
    b = alert("b", service=" checkout ")
    del b["labels"]["tidepool_service_id"]
    post(ingest, AM, payload(a, b))
    assert [i["service_id"] for i in fake.incidents.values()] == [2, 2]

    c = alert("c")
    del c["labels"]["tidepool_service_id"]
    assert post(ingest, AM, payload(c)) == (200, {"processed": 0, "ignored": 1})
    with_default = make_ingest(default_service_id=1)
    assert post(with_default, AM, payload(c))[1]["processed"] == 1
    assert fake.incidents[3]["service_id"] == 1


def test_api_failures_return_502_and_record_nothing(ingest, fake, store):
    for failure in (500, "drop", 429):
        fake.fail_next(failure)
        code, _ = post(ingest, AM, payload(alert()))
        assert code == 502
        assert store.count() == 0
    assert fake.incidents == {}
    assert post(ingest, AM, payload(alert()))[0] == 200


def _service_gets(fake):
    return fake.requests.count(("GET", "/services"))


@pytest.mark.parametrize("ttl,gets", [(60, 1), (0, 2)])
def test_services_cache_ttl(fake, ttl, gets):
    client = TidepoolClient(fake.url, timeout=2, services_ttl=ttl)
    client.list_services()
    fake.services.append({"id": 3, "name": "Billing"})
    names = [s["name"] for s in client.list_services()]
    assert _service_gets(fake) == gets
    assert ("Billing" in names) == (ttl == 0)


def test_cache_off_matches_new_service_by_name(make_ingest, fake):
    base = make_ingest(services_ttl=0)
    a = alert("a", service="billing")
    del a["labels"]["tidepool_service_id"]
    assert post(base, AM, payload(a)) == (200, {"processed": 0, "ignored": 1})
    fake.services.append({"id": 3, "name": "Billing"})
    assert post(base, AM, payload(a)) == (200, {"processed": 1, "ignored": 0})
    assert [i["service_id"] for i in fake.incidents.values()] == [3]


def test_cache_off_429_on_list_services_is_retryable(make_ingest, fake, store):
    base = make_ingest(services_ttl=0)
    a = alert(service="checkout")
    del a["labels"]["tidepool_service_id"]
    fake.fail_next(429)
    assert post(base, AM, payload(a))[0] == 502
    assert fake.requests == [("GET", "/services")]
    assert store.count() == 0 and fake.incidents == {}
    assert post(base, AM, payload(a)) == (200, {"processed": 1, "ignored": 0})


def test_permanent_api_error_is_ignored(make_ingest, fake, store):
    base = make_ingest(default_service_id=99)
    a = alert()
    del a["labels"]["tidepool_service_id"]
    assert post(base, AM, payload(a)) == (200, {"processed": 0, "ignored": 1})
    assert store.count() == 0


def test_mixed_batch_records_good_alert(ingest, fake, store):
    fake.fail_next(None, None, 500)  # create a, tag a, then create b fails
    code, out = post(ingest, AM, payload(alert("a"), alert("b")))
    assert code == 502
    assert out["processed"] == 1
    assert store.get("a") is not None and store.get("b") is None


def test_unknown_status_and_no_fingerprint_no_labels_ignored(ingest, fake):
    no_fp = alert()
    del no_fp["fingerprint"]
    no_fp["labels"] = {}
    out = post(ingest, AM, payload(alert(status="weird"), no_fp))
    assert out == (200, {"processed": 0, "ignored": 2})


def test_bad_bodies(ingest):
    assert post(ingest, AM, b"not json", raw=True)[0] == 400
    assert post(ingest, AM, b"", raw=True)[0] == 400
    assert post(ingest, AM, [])[0] == 400
    assert post(ingest, GF, {"foo": 1})[0] == 400
    assert post(ingest, GF, {"alerts": ["x"]})[0] == 400


def _raw_post(base: str, path: str, content_length: str) -> tuple[int, dict]:
    """Send headers only: urllib can't forge Content-Length; 413 is sent before the body is read."""
    u = urllib.parse.urlparse(base)
    with socket.create_connection((u.hostname, u.port), timeout=5) as s:
        s.sendall(
            f"POST {path} HTTP/1.1\r\nHost: x\r\nContent-Length: {content_length}\r\n"
            "Connection: close\r\n\r\n".encode()
        )
        data = b""
        while chunk := s.recv(4096):
            data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    return int(head.split()[1]), json.loads(body)


def test_oversized_body_gets_413(ingest, fake):
    out = _raw_post(ingest, AM, str(DEFAULT_MAX_BODY + 1))
    assert out == (413, {"error": "body too large"})
    assert fake.incidents == {}


def test_body_at_limit_is_not_413(ingest):
    code, out = post(ingest, AM, b" " * DEFAULT_MAX_BODY, raw=True)
    assert (code, out) == (400, {"error": "body is not valid JSON"})


@pytest.mark.parametrize("path", [AM, GF, PD])
@pytest.mark.parametrize("value", ["abc", "-1", "1.5"])
def test_invalid_content_length_gets_400(ingest, path, value):
    out = _raw_post(ingest, path, value)
    assert out == (400, {"error": "invalid content length"})


def test_healthz_and_unknown_routes(ingest):
    with urllib.request.urlopen(ingest + "/healthz") as r:
        assert r.status == 200
        assert json.load(r) == {"status": "ok", "open_fingerprints": 0, "version": __version__}
    assert post(ingest, "/nope", {})[0] == 404


def _healthz(base):
    try:
        with urllib.request.urlopen(base + "/healthz") as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


def test_healthz_counts_open_fingerprints_only(ingest):
    post(ingest, AM, payload(alert("a"), alert("b")))
    assert _healthz(ingest) == (
        200,
        {"status": "ok", "open_fingerprints": 2, "version": __version__},
    )
    post(ingest, AM, payload(alert("a", status="resolved")))
    assert _healthz(ingest) == (
        200,
        {"status": "ok", "open_fingerprints": 1, "version": __version__},
    )


def test_healthz_503_has_no_count_when_db_unusable(ingest, store):
    store.close()
    assert _healthz(ingest) == (503, {"status": "db unavailable", "version": __version__})


def _healthz_headers(base):
    try:
        with urllib.request.urlopen(base + "/healthz") as r:
            return r.status, r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.headers


def test_healthz_200_is_not_cacheable(ingest):
    code, headers = _healthz_headers(ingest)
    assert (code, headers["Cache-Control"]) == (200, "no-store")


def test_healthz_503_is_not_cacheable(ingest, store):
    store.close()
    code, headers = _healthz_headers(ingest)
    assert (code, headers["Cache-Control"]) == (503, "no-store")


def test_webhook_and_404_answers_carry_no_cache_control(ingest):
    for path in (AM, "/nope"):
        req = urllib.request.Request(ingest + path, method="POST", data=b"{}")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                headers = r.headers
        except urllib.error.HTTPError as e:
            headers = e.headers
        assert "Cache-Control" not in headers, path


def _age_all(store, days):
    from datetime import UTC, datetime, timedelta

    ts = (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec="seconds")
    store._db.execute("UPDATE alert_incidents SET updated_at = ?", (ts,))


def test_prune_forgets_resolved_but_not_open_fingerprints(ingest, fake, store):
    post(ingest, AM, payload(alert("done"), alert("live")))
    post(ingest, AM, payload(alert("done", status="resolved")))
    _age_all(store, 90)
    assert store.prune_resolved(30) == 1
    # open fingerprint still dedupes
    assert post(ingest, AM, payload(alert("live")))[1] == {"processed": 0, "ignored": 1}
    # forgotten fingerprint opens a new incident
    assert post(ingest, AM, payload(alert("done")))[1] == {"processed": 1, "ignored": 0}
    assert len(fake.incidents) == 3


def described(fp: str = "fp1", status: str = "firing", text: str = "Disk /var is 95% full") -> dict:
    a = alert(fp, status)
    a["annotations"]["description"] = text
    return a


NOTE = {"body": "Disk /var is 95% full", "author": "tidepool-ingest"}


@pytest.mark.parametrize("path", [AM, GF])
def test_description_posted_as_first_note(ingest, fake, path):
    assert post(ingest, path, payload(described()))[1] == {"processed": 1, "ignored": 0}
    assert fake.incidents[1]["timeline"] == [NOTE]
    assert fake.writes() == [("POST", "/incidents"), ("POST", "/incidents/1/timeline")]


@pytest.mark.parametrize("text", [None, "", "   "])
def test_no_description_posts_no_note(ingest, fake, text):
    a = alert() if text is None else described(text=text)
    assert post(ingest, AM, payload(a))[1]["processed"] == 1
    assert "timeline" not in fake.incidents[1]
    assert fake.writes() == [("POST", "/incidents")]


def test_duplicate_and_resolve_add_no_description_note_and_reopen_does(ingest, fake):
    post(ingest, AM, payload(described()))
    post(ingest, AM, payload(described()))
    post(ingest, AM, payload(described(status="resolved")))
    assert fake.incidents[1]["timeline"] == [NOTE, RESOLVED_FP1]
    assert [w for w in fake.writes() if w[1].endswith("/timeline")] == [
        ("POST", "/incidents/1/timeline")
    ]
    post(ingest, AM, payload(described(text="Disk /var is full again")))
    assert fake.incidents[2]["timeline"] == [{**NOTE, "body": "Disk /var is full again"}]


def test_long_description_is_cut_to_the_api_limit(ingest, fake):
    post(ingest, AM, payload(described(text="\U0001f525" * 1500)))
    assert fake.incidents[1]["timeline"] == [{**NOTE, "body": "\U0001f525" * 1000}]


@pytest.mark.parametrize("failure", [500, 429, "drop", 400])
def test_note_failure_is_logged_and_alert_still_processed(ingest, fake, store, caplog, failure):
    fake.fail_next(None, failure)  # create ok, note fails
    with caplog.at_level("WARNING", logger="ingest"):
        code, out = post(ingest, AM, payload(described()))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert "timeline" not in fake.incidents[1]
    row = store.get("fp1")
    assert (row.incident_id, row.state) == (1, "open")
    [rec] = [r for r in caplog.records if r.getMessage() == "incident.note_failed"]
    assert rec.levelname == "WARNING"
    assert rec.fields == {
        "incident_id": 1,
        "fingerprint": "fp1",
        "op": "add_note",
        "status": None if failure == "drop" else failure,
        "retryable": failure != 400,
    }
    # A redelivery is a duplicate: no second incident and no retried note.
    assert post(ingest, AM, payload(described()))[1] == {"processed": 0, "ignored": 1}
    assert len(fake.incidents) == 1 and "timeline" not in fake.incidents[1]


def test_p_label_opens_incident_and_unknown_label_is_logged(ingest, fake, caplog):
    post(ingest, AM, payload(alert("a1", severity="p1")))
    assert fake.incidents[1]["severity"] == "SEV1"
    assert "alert.severity_unmapped" not in caplog.text
    with caplog.at_level("WARNING", logger="ingest"):
        post(ingest, AM, payload(alert("a2", severity="p5")))
    assert fake.incidents[2]["severity"] == "SEV3"
    assert [r.fields for r in caplog.records if r.getMessage() == "alert.severity_unmapped"] == [
        {"source": "alertmanager", "label": "p5"}
    ]


@pytest.mark.parametrize(
    "label, expected",
    [
        ("major", "SEV2"),
        ("MAJOR", "SEV2"),
        ("Major", "SEV2"),
        ("medium", "SEV3"),
        ("Medium", "SEV3"),
        ("minor", "SEV4"),
        ("MINOR", "SEV4"),
    ],
)
def test_major_medium_minor_labels_are_mapped(ingest, fake, caplog, label, expected):
    with caplog.at_level("WARNING", logger="ingest"):
        post(ingest, AM, payload(alert("a1", severity=label)))
    assert fake.incidents[1]["severity"] == expected
    assert "alert.severity_unmapped" not in caplog.text


def _incident_sources(caplog):
    return {
        name: [r.fields["source"] for r in caplog.records if r.getMessage() == name]
        for name in ("incident.opened", "incident.resolved")
    }


@pytest.mark.parametrize("path, source", [(AM, "alertmanager"), (GF, "grafana")])
def test_opened_and_resolved_logs_carry_source(ingest, fake, caplog, path, source):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, path, payload(alert()))
        post(ingest, path, payload(alert(status="resolved")))
    assert _incident_sources(caplog) == {
        "incident.opened": [source],
        "incident.resolved": [source],
    }


def test_resolved_log_source_is_the_resolving_webhook(ingest, fake, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, AM, payload(alert()))
        post(ingest, GF, payload(alert(status="resolved")))
    assert _incident_sources(caplog) == {
        "incident.opened": ["alertmanager"],
        "incident.resolved": ["grafana"],
    }


def received(caplog) -> list[dict]:
    return [r.fields for r in caplog.records if r.getMessage() == "webhook.received"]


def test_received_log_counts_firing_and_resolved(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    body = payload(alert("a1"), alert("a2"), alert("a3", status="resolved"))
    post(ingest, AM, body)
    assert received(caplog) == [
        {"source": "alertmanager", "alerts": 3, "firing": 2, "resolved": 1, "receiver": None}
    ]


def test_received_log_leaves_other_statuses_out_of_both_counts(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    no_status = alert("a3")
    del no_status["status"]
    post(ingest, GF, payload(alert("a1"), alert("a2", status="weird"), no_status))
    assert received(caplog) == [{"source": "grafana", "alerts": 3, "firing": 1, "resolved": 0}]


def test_received_log_empty_alerts(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    post(ingest, AM, payload())
    assert received(caplog) == [
        {"source": "alertmanager", "alerts": 0, "firing": 0, "resolved": 0, "receiver": None}
    ]


def test_status_is_matched_case_insensitively(ingest, fake, store, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        assert post(ingest, AM, payload(alert(status="Firing")))[1]["processed"] == 1
        assert post(ingest, AM, payload(alert(status="Acknowledged")))[1]["processed"] == 1
        assert post(ingest, AM, payload(alert(status="RESOLVED")))[1]["processed"] == 1
    assert store.get("fp1").state == "resolved"
    received = [r.fields for r in caplog.records if r.getMessage() == "webhook.received"]
    assert [(f["firing"], f["resolved"]) for f in received] == [(1, 0), (0, 0), (0, 1)]
    assert not [r for r in caplog.records if r.getMessage() == "alert.ignored"]


@pytest.mark.parametrize("status", [None, 123, ["firing"], "bogus"])
def test_bad_status_is_ignored_with_raw_value(ingest, fake, caplog, status):
    with caplog.at_level("INFO", logger="ingest"):
        out = post(ingest, AM, payload(alert(status=status)))
    assert out == (200, {"processed": 0, "ignored": 1})
    [f] = [r.fields for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert (f["reason"], f["status"]) == ("bad_status", status)


def test_alertmanager_with_query_string_opens_incident(ingest, fake, store):
    code, out = post(ingest, AM + "?team=pay", payload(alert()))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    inc = fake.incidents[1]
    assert (inc["service_id"], inc["title"], inc["severity"]) == (1, "Latency is high", "SEV1")
    row = store.get("fp1")
    assert (row.incident_id, row.state, row.source) == (1, "open", "alertmanager")


def test_grafana_with_query_string_opens_incident(ingest, fake, store):
    code, out = post(ingest, GF + "?team=pay&x=1&y=2", payload(alert("g1", severity="warning")))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["severity"] == "SEV3"
    assert store.get("g1").source == "grafana"


def test_webhook_with_multiple_query_params(ingest, fake):
    body = payload(alert())
    code, out = post(ingest, AM + "?a=1&b=2&c=3", body)
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert len(fake.incidents) == 1


def test_webhook_with_query_string_bare_question_mark(ingest, fake):
    body = payload(alert())
    code, out = post(ingest, AM + "?", body)
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert len(fake.incidents) == 1


def test_multiline_summary_collapsed_in_title(ingest, fake):
    a = alert()
    a["annotations"]["summary"] = "Disk\nfull\t on  db1"
    assert post(ingest, AM, payload(a))[1]["processed"] == 1
    assert fake.incidents[1]["title"] == "Disk full on db1"


def test_configured_max_body_limit(make_ingest, fake):
    base = make_ingest(max_body_bytes=100)
    assert _raw_post(base, AM, "101") == (413, {"error": "body too large"})
    code, out = post(base, AM, b" " * 100, raw=True)
    assert (code, out) == (400, {"error": "body is not valid JSON"})
    assert fake.incidents == {}


def _utf16(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _with_url(url, text=None) -> dict:
    a = described(text=text) if text is not None else alert()
    a["generatorURL"] = url
    return a


URL = "https://grafana.example/alerting/grafana/abc/view"


def test_generator_url_is_appended_to_the_description_note(ingest, fake):
    post(ingest, AM, payload(_with_url(f"  {URL} ", "Disk is full")))
    assert fake.incidents[1]["timeline"] == [{**NOTE, "body": f"Disk is full\nSource: {URL}"}]


@pytest.mark.parametrize("text", [None, "   "])
def test_generator_url_alone_makes_a_note(ingest, fake, text):
    post(ingest, AM, payload(_with_url(URL, text)))
    assert fake.incidents[1]["timeline"] == [{**NOTE, "body": f"Source: {URL}"}]


@pytest.mark.parametrize("url", ["", "  ", 5, f"{URL}\nSource: evil"])
def test_unusable_generator_url_leaves_note_as_before(ingest, fake, url):
    post(ingest, AM, payload(_with_url(url, "Disk /var is 95% full")))
    assert fake.incidents[1]["timeline"] == [NOTE]
    post(ingest, AM, payload(_with_url(url) | {"fingerprint": "fp2"}))
    assert "timeline" not in fake.incidents[2]


@pytest.mark.parametrize("char", ["x", "\U0001f525"])
def test_long_description_is_shortened_so_source_line_survives(ingest, fake, char):
    post(ingest, AM, payload(_with_url(URL, char * 2500)))
    body = fake.incidents[1]["timeline"][0]["body"]
    assert body.endswith(f"\nSource: {URL}")
    assert _utf16(body) <= 2000
    assert _utf16(body) >= 1998
    body.encode("utf-16-le")


def test_oversize_generator_url_is_dropped_and_logged(ingest, fake, caplog):
    with caplog.at_level("WARNING", logger="ingest"):
        post(ingest, AM, payload(_with_url("https://x/" + "a" * 2000, "Disk /var is 95% full")))
    assert fake.incidents[1]["timeline"] == [NOTE]
    messages = [r.getMessage() for r in caplog.records]
    assert "incident.source_url_too_long" in messages
    assert "incident.note_failed" not in messages


def _receiver_logged(ingest, caplog, receiver, path=AM):
    caplog.set_level("INFO", logger="ingest")
    body = payload(alert())
    if receiver is not ABSENT:
        body["receiver"] = receiver
    post(ingest, path, body)
    return received(caplog)[0]


ABSENT = object()


def test_received_log_has_alertmanager_receiver(ingest, caplog):
    assert _receiver_logged(ingest, caplog, "team-a")["receiver"] == "team-a"


def test_received_log_receiver_null_when_absent(ingest, caplog):
    assert _receiver_logged(ingest, caplog, ABSENT)["receiver"] is None


@pytest.mark.parametrize("value", [123, ["x"], {"a": 1}, "", True])
def test_received_log_receiver_null_when_not_a_string(ingest, caplog, value):
    assert _receiver_logged(ingest, caplog, value)["receiver"] is None


def test_received_log_receiver_cut_to_200(ingest, caplog):
    assert _receiver_logged(ingest, caplog, "r" * 500)["receiver"] == "r" * 200


def test_received_log_grafana_has_no_receiver(ingest, caplog):
    assert "receiver" not in _receiver_logged(ingest, caplog, "team-a", GF)
