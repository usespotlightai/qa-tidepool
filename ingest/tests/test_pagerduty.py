from __future__ import annotations

import hashlib
import hmac
import json
import urllib.error
import urllib.request
from typing import Any

import pytest
from conftest import post as raw_post

PATH = "/webhooks/pagerduty"
SECRET = "s3cret"


def sign(secret: str, raw: bytes) -> str:
    return hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()


def post(base: str, path: str, body: Any, raw: bool = False, headers: dict[str, str] | None = None):
    """Posts with a valid signature unless headers are given."""
    data = body if raw else json.dumps(body).encode()
    if headers is None:
        headers = {"X-PagerDuty-Signature": "v1=" + sign(SECRET, data)}
    return raw_post(base, path, data, raw=True, headers=headers)


@pytest.fixture
def ingest(make_ingest):
    return make_ingest(pagerduty_secret=SECRET)


def pd(event_type: str = "incident.triggered", id: Any = "P1", **data: Any) -> dict[str, Any]:
    d: dict[str, Any] = {"id": id, "title": "Checkout down", "urgency": "high"}
    d.update(data)
    return {"event": {"event_type": event_type, "data": d}}


def sev(fake) -> str:
    return list(fake.incidents.values())[-1]["severity"]


def test_trigger_opens_incident(ingest, fake):
    body = pd(priority={"summary": "P1"}, service={"summary": "Checkout"})
    assert post(ingest, PATH, body) == (200, {"processed": 1, "ignored": 0})
    inc = fake.incidents[1]
    assert inc["severity"] == "SEV1"
    assert inc["title"] == "Checkout down"
    assert inc["service_id"] == 2


def test_default_service(make_ingest, fake):
    base = make_ingest(default_service_id=1, pagerduty_secret=SECRET)
    assert post(base, PATH, pd(service={"summary": "Unknown"}))[1]["processed"] == 1
    assert fake.incidents[1]["service_id"] == 1


def test_no_service_ignored(ingest, fake):
    assert post(ingest, PATH, pd()) == (200, {"processed": 0, "ignored": 1})


@pytest.mark.parametrize(
    "extra,expected",
    [
        ({"priority": {"summary": "P2"}}, "SEV2"),
        ({"priority": {"summary": " p3 "}}, "SEV3"),
        ({"priority": {"summary": "P4"}}, "SEV4"),
        ({"priority": {"summary": "P5"}}, "SEV4"),
        ({"priority": None, "urgency": "high"}, "SEV2"),
        ({"priority": None, "urgency": "low"}, "SEV3"),
        ({"priority": None, "urgency": "weird"}, "SEV3"),
        ({"priority": {"summary": "P9"}, "urgency": "low"}, "SEV3"),
        ({"priority": {"summary": "P1"}, "urgency": "low"}, "SEV1"),
    ],
)
def test_severity(ingest, fake, extra, expected):
    body = pd(service={"summary": "API"}, **extra)
    assert post(ingest, PATH, body)[1]["processed"] == 1
    assert sev(fake) == expected


def test_title_fallback_and_limit(ingest, fake):
    post(ingest, PATH, pd(id="X9", title="  ", service={"summary": "API"}))
    post(ingest, PATH, pd(id="X10", title="a" * 300, service={"summary": "API"}))
    assert fake.incidents[1]["title"] == "PagerDuty incident X9"
    assert len(fake.incidents[2]["title"]) == 200


def test_resolve_acknowledges_then_resolves(ingest, fake):
    svc = {"summary": "API"}
    post(ingest, PATH, pd(priority={"summary": "P2"}, service=svc))
    assert post(ingest, PATH, pd("incident.resolved")) == (200, {"processed": 1, "ignored": 0})
    assert [p for _, p in fake.writes()] == [
        "/incidents",
        "/incidents/1/acknowledge",
        "/incidents/1/resolve",
    ]
    assert fake.incidents[1]["status"] == "resolved"
    assert fake.incidents[1]["timeline"] == [
        {"body": "Resolved by PagerDuty alert pagerduty:P1", "author": None}
    ]


def test_resolve_sev4(ingest, fake):
    post(ingest, PATH, pd(priority={"summary": "P4"}, service={"summary": "API"}))
    assert post(ingest, PATH, pd("incident.resolved"))[1]["processed"] == 1
    assert fake.incidents[1]["status"] == "resolved"


def test_duplicate_trigger_ignored(ingest, fake):
    body = pd(service={"summary": "API"})
    post(ingest, PATH, body)
    assert post(ingest, PATH, body) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1


def test_resolve_unknown_ignored(ingest, fake):
    assert post(ingest, PATH, pd("incident.resolved", id="nope")) == (
        200,
        {"processed": 0, "ignored": 1},
    )
    assert fake.writes() == []


@pytest.mark.parametrize("id", ["", "   ", None])
def test_blank_id_ignored(ingest, fake, id):
    assert post(ingest, PATH, pd(id=id)) == (200, {"processed": 0, "ignored": 1})
    assert fake.requests == []


def test_missing_id_ignored(ingest, fake):
    body = pd()
    del body["event"]["data"]["id"]
    assert post(ingest, PATH, body) == (200, {"processed": 0, "ignored": 1})


def test_unsupported_event(ingest, fake):
    assert post(ingest, PATH, pd("incident.annotated")) == (202, {"processed": 0, "ignored": 1})
    assert fake.requests == []


def received(caplog) -> list[dict[str, Any]]:
    return [r.fields for r in caplog.records if r.getMessage() == "webhook.received"]


def test_unsupported_event_received_log_counts_zero(ingest, caplog):
    caplog.set_level("INFO", logger="ingest")
    post(ingest, PATH, pd("incident.annotated"))
    assert received(caplog) == [{"source": "pagerduty", "alerts": 1, "firing": 0, "resolved": 0}]


@pytest.mark.parametrize(
    "event_type, firing, resolved",
    [("incident.triggered", 1, 0), ("incident.acknowledged", 0, 0), ("incident.resolved", 0, 1)],
)
def test_received_log_counts_firing_and_resolved(ingest, caplog, event_type, firing, resolved):
    caplog.set_level("INFO", logger="ingest")
    post(ingest, PATH, pd(event_type, service={"summary": "API"}))
    assert received(caplog) == [
        {"source": "pagerduty", "alerts": 1, "firing": firing, "resolved": resolved}
    ]


@pytest.mark.parametrize(
    "body",
    [
        [],
        {},
        {"event": "x"},
        {"event": {"event_type": 5, "data": {}}},
        {"event": {"data": {}}},
        {"event": {"event_type": "incident.triggered", "data": []}},
        {"event": {"event_type": "incident.triggered"}},
    ],
)
def test_malformed(ingest, body):
    assert post(ingest, PATH, body) == (
        400,
        {"error": "body must be a PagerDuty v3 webhook event"},
    )


def test_invalid_json(ingest):
    assert post(ingest, PATH, b"{nope", raw=True) == (400, {"error": "body is not valid JSON"})


def test_get_is_405(ingest):
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(ingest + PATH, timeout=5)
    assert e.value.code == 405


@pytest.mark.parametrize("status", [429, 503])
def test_retryable_failure_then_redelivery(ingest, fake, store, status):
    body = pd(service={"summary": "API"})
    fake.fail_next(status)  # the services lookup fails
    code, _ = post(ingest, PATH, body)
    assert code == 502
    assert store.get("pagerduty:P1") is None
    assert post(ingest, PATH, body) == (200, {"processed": 1, "ignored": 0})
    assert store.get("pagerduty:P1") is not None


def test_other_sources_unaffected(ingest, fake):
    from conftest import alert, payload

    assert post(ingest, "/webhooks/alertmanager", payload(alert("a")))[1]["processed"] == 1
    assert post(ingest, "/webhooks/grafana", payload(alert("g")))[1]["processed"] == 1
    assert post(ingest, PATH, pd(service={"summary": "API"}))[1]["processed"] == 1
    assert len(fake.incidents) == 3


def sig_post(base, body, header, raw=None):
    data = raw if raw is not None else json.dumps(body).encode()
    return raw_post(base, PATH, data, raw=True, headers={"X-PagerDuty-Signature": header})


def good(body) -> str:
    return "v1=" + sign(SECRET, json.dumps(body).encode())


@pytest.mark.parametrize("pos", ["first", "middle", "last"])
def test_multiple_signatures(ingest, fake, pos):
    body = pd(service={"summary": "API"})
    parts = ["v1=" + "0" * 64, "v1=" + "f" * 64]
    parts.insert({"first": 0, "middle": 1, "last": 2}[pos], good(body))
    assert sig_post(ingest, body, " , ".join(parts))[0] == 200
    assert len(fake.incidents) == 1


def test_uppercase_hex_accepted(ingest):
    body = pd(service={"summary": "API"})
    assert sig_post(ingest, body, good(body).upper().replace("V1=", "v1="))[0] == 200


@pytest.mark.parametrize(
    "header",
    [
        None,
        "",
        "   ",
        "garbage",
        "v2=abc",
        "v1=",
        "v1=zz",
        "v1=\u00e9\u00e9".encode().decode("latin-1"),
    ],
)
def test_bad_header_is_401(ingest, fake, header):
    body = pd(service={"summary": "API"})
    headers = {} if header is None else {"X-PagerDuty-Signature": header}
    assert post(ingest, PATH, body, headers=headers) == (401, {"error": "invalid signature"})
    assert fake.requests == []


def test_v2_only_is_401(ingest, fake):
    body = pd(service={"summary": "API"})
    assert sig_post(ingest, body, "v2=" + sign(SECRET, json.dumps(body).encode()))[0] == 401


def test_wrong_secret_is_401(ingest, fake):
    body = pd(service={"summary": "API"})
    header = "v1=" + sign("other", json.dumps(body).encode())
    assert sig_post(ingest, body, header)[0] == 401
    assert fake.requests == []


def test_altered_body_is_401(ingest, fake):
    body = pd(service={"summary": "API"})
    header = good(body)
    body["event"]["data"]["title"] = "tampered"
    assert sig_post(ingest, body, header)[0] == 401
    assert fake.requests == []


def test_bad_signature_beats_invalid_json(ingest, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        assert sig_post(ingest, None, "v1=00", raw=b"{nope")[0] == 401
    recs = [r for r in caplog.records if r.getMessage() == "webhook.rejected"]
    assert [r.fields["reason"] for r in recs] == ["bad_signature"]


def test_valid_signature_malformed_event_is_400(ingest):
    assert sig_post(ingest, {}, good({}))[0] == 400


def test_secret_unset_is_503(make_ingest, fake):
    base = make_ingest()
    body = pd(service={"summary": "API"})
    assert post(base, PATH, body) == (503, {"error": "pagerduty webhook secret not configured"})
    assert fake.requests == []


def test_other_routes_need_no_signature(make_ingest, fake):
    from conftest import alert, payload

    base = make_ingest()
    assert raw_post(base, "/webhooks/alertmanager", payload(alert("a")))[0] == 200
    assert raw_post(base, "/webhooks/grafana", payload(alert("g")))[0] == 200


def test_trigger_posts_no_description_note(ingest, fake):
    body = pd(service={"summary": "Checkout"}, description="Checkout returns 500s")
    assert post(ingest, PATH, body)[1]["processed"] == 1
    assert "timeline" not in fake.incidents[1]
    assert not [w for w in fake.writes() if w[1].endswith("/timeline")]


def _open(ingest, **extra):
    post(ingest, PATH, pd(service={"summary": "API"}, priority={"summary": "P2"}, **extra))


def test_ack_acknowledges_incident(ingest, fake, store):
    _open(ingest)
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 1, "ignored": 0})
    assert [p for _, p in fake.writes()] == ["/incidents", "/incidents/1/acknowledge"]
    assert fake.incidents[1]["status"] == "acknowledged"
    assert store.get("pagerduty:P1").state == "open"


def test_ack_then_resolve(ingest, fake):
    _open(ingest)
    post(ingest, PATH, pd("incident.acknowledged"))
    assert post(ingest, PATH, pd("incident.resolved"))[1]["processed"] == 1
    assert fake.incidents[1]["status"] == "resolved"


def test_ack_twice_tolerates_409(ingest, fake):
    _open(ingest)
    post(ingest, PATH, pd("incident.acknowledged"))
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["status"] == "acknowledged"


def test_ack_unknown_ignored(ingest, fake):
    assert post(ingest, PATH, pd("incident.acknowledged", id="nope")) == (
        200,
        {"processed": 0, "ignored": 1},
    )
    assert fake.requests == []


def test_ack_after_resolve_ignored(ingest, fake):
    _open(ingest)
    post(ingest, PATH, pd("incident.resolved"))
    n = len(fake.requests)
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.requests) == n


def test_ack_missing_incident_ignored_row_stays_open(ingest, fake, store):
    _open(ingest)
    del fake.incidents[1]
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 0, "ignored": 1})
    assert store.get("pagerduty:P1").state == "open"


@pytest.mark.parametrize("status", [429, 503])
def test_ack_retryable_then_redelivery(ingest, fake, status):
    _open(ingest)
    fake.fail_next(status)
    assert post(ingest, PATH, pd("incident.acknowledged"))[0] == 502
    assert fake.incidents[1]["status"] == "triggered"
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["status"] == "acknowledged"


@pytest.mark.parametrize("id", ["", None])
def test_ack_blank_id_ignored(ingest, fake, id):
    assert post(ingest, PATH, pd("incident.acknowledged", id=id)) == (
        200,
        {"processed": 0, "ignored": 1},
    )
    assert fake.requests == []


def test_opened_and_resolved_logs_carry_pagerduty_source(ingest, fake, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, PATH, pd(service={"summary": "API"}))
        post(ingest, PATH, pd("incident.resolved"))
    for name in ("incident.opened", "incident.resolved"):
        [rec] = [r for r in caplog.records if r.getMessage() == name]
        assert rec.fields["source"] == "pagerduty"
