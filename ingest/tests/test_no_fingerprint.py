from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from conftest import alert, payload, post

GF = "/webhooks/grafana"
FIXTURE = json.loads((Path(__file__).parent / "grafana_no_fingerprint.json").read_text())


def resolved(body):
    body = copy.deepcopy(body)
    body["status"] = "resolved"
    for a in body["alerts"]:
        a["status"] = "resolved"
        a["endsAt"] = "2026-11-30T10:05:00Z"
    return body


def test_firing_redelivery_and_resolve(ingest, fake):
    assert "fingerprint" not in FIXTURE["alerts"][0]
    assert post(ingest, GF, FIXTURE) == (200, {"processed": 1, "ignored": 0})
    assert len(fake.incidents) == 1
    assert post(ingest, GF, FIXTURE) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1
    assert post(ingest, GF, resolved(FIXTURE)) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["status"] == "resolved"


def test_derived_fingerprint_logged_once(ingest, caplog):
    with caplog.at_level("WARNING", logger="ingest"):
        post(ingest, GF, FIXTURE)
    assert [r.getMessage() for r in caplog.records].count("alert.fingerprint_derived") == 1


def test_different_labels_get_different_fingerprints(ingest, fake):
    a, b = alert(), alert(alertname="Other")
    del a["fingerprint"], b["fingerprint"]
    assert post(ingest, GF, payload(a, b)) == (200, {"processed": 2, "ignored": 0})
    assert len(fake.incidents) == 2


@pytest.mark.parametrize("bad", [123, None, "  ", ["x"]])
def test_wrong_type_fingerprint_is_missing(ingest, fake, bad):
    a = alert()
    a["fingerprint"] = bad
    assert post(ingest, GF, payload(a)) == (200, {"processed": 1, "ignored": 0})
    assert post(ingest, GF, payload(a)) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1


def test_real_fingerprint_unchanged(ingest, store):
    post(ingest, GF, payload(alert("real1")))
    assert store.get("real1").state == "open"


def test_no_labels_no_fingerprint_ignored(ingest, fake):
    a = alert()
    del a["fingerprint"]
    a["labels"] = {}
    assert post(ingest, GF, payload(a)) == (200, {"processed": 0, "ignored": 1})
    assert not fake.incidents


def test_same_labels_different_rules_get_different_fingerprints(ingest, fake):
    a, b = alert(), alert()
    del a["fingerprint"], b["fingerprint"]
    a["generatorURL"] = "https://grafana.example/alerting/grafana/rule-a/view"
    b["generatorURL"] = "https://grafana.example/alerting/grafana/rule-b/view"
    assert post(ingest, GF, payload(a, b)) == (200, {"processed": 2, "ignored": 0})
    assert len(fake.incidents) == 2


def test_changing_annotations_do_not_change_identity(ingest, fake):
    first = copy.deepcopy(FIXTURE)
    first["alerts"][0]["annotations"] = {"summary": "Latency 950", "valueString": "value=950"}
    again = copy.deepcopy(FIXTURE)
    again["alerts"][0]["annotations"] = {"summary": "Latency 1200", "valueString": "value=1200"}
    assert post(ingest, GF, first) == (200, {"processed": 1, "ignored": 0})
    assert post(ingest, GF, again) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1
    done = resolved(FIXTURE)
    done["alerts"][0]["annotations"] = {"summary": "Recovered"}
    assert post(ingest, GF, done) == (200, {"processed": 1, "ignored": 0})
    assert fake.incidents[1]["status"] == "resolved"


def test_missing_generator_url_falls_back_to_labels(ingest, fake):
    a = alert()
    del a["fingerprint"]
    b = copy.deepcopy(a)
    b["annotations"] = {"summary": "different"}
    assert post(ingest, GF, payload(a)) == (200, {"processed": 1, "ignored": 0})
    assert post(ingest, GF, payload(b)) == (200, {"processed": 0, "ignored": 1})
    assert len(fake.incidents) == 1
