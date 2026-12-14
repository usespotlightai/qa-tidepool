from __future__ import annotations

import hashlib
import hmac
import logging

import pytest
from conftest import post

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


def test_wrong_shape_not_logged_as_rejected(ingest, caplog):
    with caplog.at_level("INFO", logger="ingest"):
        status, _ = post(ingest, "/webhooks/grafana", {})
    assert status == 400
    assert rejected(caplog) == []
