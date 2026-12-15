from __future__ import annotations

import hashlib
import hmac
import logging

import pytest
from conftest import post
from test_webhooks import DEFAULT_MAX_BODY, _raw_post

SECRET = "s3cret"


def rejected(caplog):
    return [r for r in caplog.records if r.getMessage() == "webhook.rejected"]


@pytest.mark.parametrize("source", ["alertmanager", "grafana", "pagerduty"])
def test_invalid_json_logged(make_ingest, caplog, source):
    base = make_ingest(pagerduty_secret=SECRET)
    raw = b"{nope"
    headers = {}
    if source == "pagerduty":
        headers["X-PagerDuty-Signature"] = (
            "v1=" + hmac.new(SECRET.encode(), raw, hashlib.sha256).hexdigest()
        )
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = post(base, f"/webhooks/{source}", raw, raw=True, headers=headers)
    assert status == 400
    recs = rejected(caplog)
    assert len(recs) == 1
    assert recs[0].levelno == logging.WARNING
    assert recs[0].fields == {"source": source, "reason": "invalid_json"}


@pytest.mark.parametrize("source", ["alertmanager", "grafana"])
@pytest.mark.parametrize("body", [{}, {"alerts": "x"}, {"alerts": [1]}, []])
def test_bad_shape_logged(ingest, caplog, source, body):
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = post(ingest, f"/webhooks/{source}", body)
    assert status == 400
    recs = rejected(caplog)
    assert len(recs) == 1
    assert recs[0].levelno == logging.WARNING
    assert recs[0].fields == {"source": source, "reason": "bad_shape"}


def test_pagerduty_bad_shape_logged(make_ingest, caplog):
    base = make_ingest(pagerduty_secret=SECRET)
    raw = b"{}"
    headers = {
        "X-PagerDuty-Signature": "v1=" + hmac.new(SECRET.encode(), raw, hashlib.sha256).hexdigest()
    }
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = post(base, "/webhooks/pagerduty", raw, raw=True, headers=headers)
    assert status == 400
    recs = rejected(caplog)
    assert len(recs) == 1
    assert recs[0].levelno == logging.WARNING
    assert recs[0].fields == {"source": "pagerduty", "reason": "bad_shape"}


def test_valid_payload_not_rejected(ingest, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, "/webhooks/grafana", {"alerts": []})
    assert rejected(caplog) == []


@pytest.mark.parametrize("source", ["alertmanager", "grafana", "pagerduty"])
def test_body_too_large_logged(ingest, caplog, source):
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = _raw_post(ingest, f"/webhooks/{source}", str(DEFAULT_MAX_BODY + 1))
    assert status == 413
    recs = rejected(caplog)
    assert len(recs) == 1
    assert recs[0].levelno == logging.WARNING
    assert recs[0].fields == {"source": source, "reason": "body_too_large"}


@pytest.mark.parametrize("source", ["alertmanager", "grafana", "pagerduty"])
@pytest.mark.parametrize("value", ["abc", "-1", "1.5"])
def test_invalid_content_length_logged(ingest, caplog, source, value):
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = _raw_post(ingest, f"/webhooks/{source}", value)
    assert status == 400
    recs = rejected(caplog)
    assert len(recs) == 1
    assert recs[0].levelno == logging.WARNING
    assert recs[0].fields == {"source": source, "reason": "invalid_content_length"}
