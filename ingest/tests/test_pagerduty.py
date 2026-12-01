from __future__ import annotations

import urllib.error
import urllib.request
from typing import Any

import pytest
from conftest import post

PATH = "/webhooks/pagerduty"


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
    base = make_ingest(default_service_id=1)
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
    assert post(ingest, PATH, pd("incident.acknowledged")) == (200, {"processed": 0, "ignored": 1})
    assert fake.requests == []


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
