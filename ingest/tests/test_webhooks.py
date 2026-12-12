from __future__ import annotations

import urllib.request

import pytest
from conftest import alert, payload, post

from ingest.tidepool import TidepoolClient

AM = "/webhooks/alertmanager"
GF = "/webhooks/grafana"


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


def test_resolve_acks_first_then_resolves(ingest, fake, store):
    post(ingest, AM, payload(alert()))
    code, out = post(ingest, AM, payload(alert(status="resolved")))
    assert (code, out) == (200, {"processed": 1, "ignored": 0})
    assert fake.writes()[1:] == [
        ("POST", "/incidents/1/acknowledge"),
        ("POST", "/incidents/1/resolve"),
    ]
    assert fake.incidents[1]["status"] == "resolved"
    assert store.get("fp1").state == "resolved"


def test_resolve_sev4(ingest, fake):
    post(ingest, AM, payload(alert(severity="info")))
    assert post(ingest, AM, payload(alert(status="resolved")))[1]["processed"] == 1
    assert fake.incidents[1]["status"] == "resolved"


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
    fake.fail_next(None, 500)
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


def test_healthz_and_unknown_routes(ingest):
    with urllib.request.urlopen(ingest + "/healthz") as r:
        assert r.status == 200
    assert post(ingest, "/nope", {})[0] == 404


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
