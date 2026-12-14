from __future__ import annotations

import pytest
from conftest import alert, payload, post

GF = "/webhooks/grafana"


def warnings(caplog):
    return [r for r in caplog.records if r.getMessage() == "alert.service_id_invalid"]


def run(ingest, caplog, *alerts):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(*alerts))
    return warnings(caplog)


def test_invalid_id_without_fallback_warns_and_is_ignored(ingest, caplog):
    a = alert(tidepool_service_id="abc")
    recs = run(ingest, caplog, a)
    assert len(recs) == 1
    assert recs[0].levelname == "WARNING"
    assert recs[0].fields["value"] == "abc"
    assert recs[0].fields["fingerprint"] == "fp1"
    assert recs[0].fields["source"] == "grafana"
    ignored = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert ignored[0].fields["reason"] == "no_service"


def test_invalid_id_with_service_name_warns_and_opens(ingest, caplog):
    recs = run(ingest, caplog, alert(tidepool_service_id="abc", service="Checkout"))
    assert len(recs) == 1
    opened = [r for r in caplog.records if r.getMessage() == "incident.opened"]
    assert opened[0].fields["service_id"] == 2


@pytest.mark.parametrize("raw", ["0", "-3"])
def test_non_positive_warns(ingest, caplog, raw):
    assert len(run(ingest, caplog, alert(tidepool_service_id=raw))) == 1


@pytest.mark.parametrize("raw", ["7", "", "  "])
def test_valid_or_blank_does_not_warn(ingest, caplog, raw):
    assert run(ingest, caplog, alert(tidepool_service_id=raw)) == []


def test_absent_label_does_not_warn(ingest, caplog):
    a = alert()
    del a["labels"]["tidepool_service_id"]
    assert run(ingest, caplog, a) == []


def test_one_warning_per_alert(ingest, caplog):
    recs = run(
        ingest,
        caplog,
        alert("a", tidepool_service_id="abc"),
        alert("b", tidepool_service_id="xyz"),
    )
    assert [r.fields["fingerprint"] for r in recs] == ["a", "b"]


def test_repeated_firing_does_not_warn_again(ingest, caplog):
    a = alert(tidepool_service_id="abc", service="Checkout")
    assert len(run(ingest, caplog, a)) == 1
    assert len(run(ingest, caplog, a)) == 1
