from __future__ import annotations

import pytest
from conftest import alert, payload, post

GF = "/webhooks/grafana"


def ignored_fields(caplog):
    recs = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert len(recs) == 1
    return recs[0].fields


def no_service_alert(**labels):
    a = alert(**labels)
    if "tidepool_service_id" not in labels:
        del a["labels"]["tidepool_service_id"]
    return a


def test_misspelt_service_logged(ingest, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(no_service_alert(service="chekout")))
    f = ignored_fields(caplog)
    assert f["reason"] == "no_service"
    assert f["service"] == "chekout"
    assert f["tidepool_service_id"] is None
    assert f["fingerprint"] == "fp1"


@pytest.mark.parametrize("raw", ["0", "abc"])
def test_invalid_service_id_logged_raw(ingest, caplog, raw):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(no_service_alert(tidepool_service_id=raw)))
    f = ignored_fields(caplog)
    assert f["tidepool_service_id"] == raw
    assert f["service"] is None


def test_no_service_labels_logged_as_null(ingest, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(no_service_alert()))
    f = ignored_fields(caplog)
    assert f["service"] is None
    assert f["tidepool_service_id"] is None
