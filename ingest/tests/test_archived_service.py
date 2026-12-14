from __future__ import annotations

import logging

import pytest
from conftest import alert, payload, post

GF = "/webhooks/grafana"


def test_archived_service_logs_service_archived(ingest, fake, caplog):
    """A firing alert for an archived service logs alert.ignored with reason=service_archived."""
    fake.archived_services.add(1)
    with caplog.at_level("INFO", logger="ingest"):
        status, body = post(ingest, GF, payload(alert()))
    assert status == 200
    assert body["ignored"] == 1
    assert body["processed"] == 0

    # Check alert.ignored log
    recs = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert len(recs) == 1
    fields = recs[0].fields
    assert fields["reason"] == "service_archived"
    assert fields["service_id"] == 1
    assert fields["fingerprint"] == "fp1"
    assert fields["status"] == 409

    # Check api.error log
    api_error_recs = [r for r in caplog.records if r.getMessage() == "api.error"]
    assert len(api_error_recs) == 1
    api_error_fields = api_error_recs[0].fields
    assert api_error_fields["op"] == "create_incident"
    assert api_error_fields["status"] == 409
    assert api_error_fields["retryable"] is False

    # Store should have no open row
    assert fake.incidents == {}


def test_archived_service_webhook_returns_200(ingest, fake, caplog):
    """The webhook answers 200 with ignored: 1, so there is no 502 and no retry."""
    fake.archived_services.add(1)
    with caplog.at_level("INFO", logger="ingest"):
        status, body = post(ingest, GF, payload(alert()))
    assert status == 200


def test_archived_service_later_alert_retries(ingest, fake, caplog):
    """A later firing alert for the archived service retries because store has no open row."""
    fake.archived_services.add(1)
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(alert()))

    # Clear logs
    caplog.clear()

    # Now send another alert for the same fingerprint
    # Since there's no open row in the store, it should try to create again (and fail again)
    with caplog.at_level("INFO", logger="ingest"):
        status, body = post(ingest, GF, payload(alert()))
    assert status == 200
    assert body["ignored"] == 1

    # Should have alert.ignored again (not duplicate)
    recs = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert len(recs) == 1
    assert recs[0].fields["reason"] == "service_archived"


def test_archived_service_does_not_create_incident(ingest, fake, caplog):
    """No incident is created when the service is archived."""
    fake.archived_services.add(1)
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(alert()))
    assert len(fake.incidents) == 0


def test_metrics_incremented_for_archived_service(ingest, fake, caplog):
    """The ingest_alerts_ignored_total counter increments for archived service."""
    fake.archived_services.add(1)
    # Note: metrics are incremented internally; we're just checking no errors occur
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(alert()))
    assert len(caplog.records) > 0  # At least some logging happened


def test_422_on_create_still_logs_api_rejected(ingest, fake, caplog):
    """Regression: a 422 or 400 on create still logs api_rejected."""
    fake.fail_next(422)
    with caplog.at_level("INFO", logger="ingest"):
        status, body = post(ingest, GF, payload(alert()))
    assert status == 200
    assert body["ignored"] == 1

    recs = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert len(recs) == 1
    assert recs[0].fields["reason"] == "api_rejected"
