from __future__ import annotations

import pytest
from conftest import alert, payload, post

AM = "/webhooks/alertmanager"


@pytest.mark.parametrize("name", ["Watchdog", "InfoInhibitor"])
@pytest.mark.parametrize("status", ["firing", "resolved"])
def test_heartbeat_alerts_ignored(ingest, fake, caplog, name, status):
    with caplog.at_level("INFO", logger="ingest"):
        assert post(ingest, AM, payload(alert(status=status, alertname=name))) == (
            200,
            {"processed": 0, "ignored": 1},
        )
    assert fake.incidents == {}
    recs = [r for r in caplog.records if r.getMessage() == "alert.ignored"]
    assert [r.fields["reason"] for r in recs] == ["heartbeat"]


@pytest.mark.parametrize("name", ["watchdog", "WatchdogExtra", "INFOINHIBITOR"])
def test_heartbeat_match_is_exact(ingest, fake, name):
    assert post(ingest, AM, payload(alert(alertname=name))) == (200, {"processed": 1, "ignored": 0})
    assert len(fake.incidents) == 1
