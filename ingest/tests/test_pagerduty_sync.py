from __future__ import annotations

import time
from datetime import UTC, datetime

import pytest

from ingest.config import Config, ConfigError
from ingest.pagerduty_sync import PagerDutyClient, seconds_until_next, start_sync, sync_once
from ingest.tidepool import TidepoolClient

TOKEN = "s3cret-token"


def svc(name, *teams, status="__unset__"):
    d = {"name": name, "teams": [{"summary": t} for t in teams]}
    if status != "__unset__":
        d["status"] = status
    return d


@pytest.fixture
def pd(fake_pd):
    return PagerDutyClient(fake_pd.url, TOKEN, timeout=2)


@pytest.fixture
def tp(fake):
    return TidepoolClient(fake.url, timeout=2)


def names(fake):
    return {s["name"]: s.get("owner_team") for s in fake.services}


def test_creates_only_missing_with_team(fake, fake_pd, pd, tp):
    fake_pd.services = [svc("API", "Core"), svc("Billing", "Payments")]
    counts = sync_once(pd, tp)
    assert counts == {"seen": 2, "created": 1, "existing": 1, "failed": 0, "skipped_disabled": 0}
    assert names(fake)["Billing"] == "Payments"
    assert len(fake.services) == 3


def test_idempotent_and_case_insensitive(fake, fake_pd, pd, tp):
    fake_pd.services = [svc(" billing ", "Pay"), svc("BILLING", "Pay"), svc("api", "x")]
    assert sync_once(pd, tp)["created"] == 1
    assert sync_once(pd, tp)["created"] == 0
    assert len(fake.services) == 3
    assert not [r for r in fake.writes() if r[1] != "/services"]


def test_team_fallbacks(fake, fake_pd, pd, tp):
    fake_pd.services = [svc("A1"), svc("A2", "  "), svc("A3", "First", "Second")]
    sync_once(pd, tp)
    got = names(fake)
    assert got["A1"] == got["A2"] == "unassigned"
    assert got["A3"] == "First"


def test_pagination(fake, fake_pd, pd, tp):
    fake_pd.page_size = 2
    fake_pd.services = [svc(f"S{i}", "T") for i in range(5)]
    assert sync_once(pd, tp)["created"] == 5


def test_409_counts_as_existing(fake, fake_pd, pd, tp):
    fake_pd.services = [svc("Raced", "T")]
    tp.list_services()  # warm cache so the race is invisible to the sync
    fake.services.append({"id": 9, "name": "raced", "owner_team": "x"})
    counts = sync_once(pd, TidepoolClient(fake.url, timeout=2))
    assert counts["created"] == 0


@pytest.mark.parametrize("status", [429, 500])
def test_create_failure_continues_and_next_run_creates(fake, fake_pd, pd, tp, status, caplog):
    fake_pd.services = [svc("N1", "T"), svc("N2", "T")]
    tp.list_services()
    fake.fail_next(status)  # next request is the first POST
    caplog.set_level("INFO", logger="ingest")
    counts = sync_once(pd, tp)
    assert counts["failed"] == 1 and counts["created"] == 1
    assert any(r.getMessage() == "pagerduty.service_failed" for r in caplog.records)
    assert sync_once(pd, tp)["created"] == 1
    assert {"N1", "N2"} <= set(names(fake))


@pytest.mark.parametrize("status", [401, 500])
def test_pd_failure_creates_nothing_and_hides_token(fake, fake_pd, pd, tp, status, caplog):
    fake_pd.services = [svc("X", "T")]
    fake_pd.status = status
    caplog.set_level("INFO", logger="ingest")
    assert sync_once(pd, tp) is None
    assert fake.writes() == []
    assert any(r.getMessage() == "pagerduty.sync_failed" for r in caplog.records)
    assert TOKEN not in caplog.text and TOKEN not in str(
        [getattr(r, "fields", {}) for r in caplog.records]
    )


def _sync_error(status, caplog, fake_pd, pd, tp):
    fake_pd.services = [svc("X", "T")]
    fake_pd.status = status
    caplog.set_level("INFO", logger="ingest")
    assert sync_once(pd, tp) is None
    (rec,) = [r for r in caplog.records if r.getMessage() == "pagerduty.sync_failed"]
    return rec.fields["error"]


@pytest.mark.parametrize("status", [401, 403])
def test_pd_auth_failure_says_token_rejected(fake, fake_pd, pd, tp, status, caplog):
    error = _sync_error(status, caplog, fake_pd, pd, tp)
    assert error.startswith(f"GET /services: HTTP {status}")
    assert "PAGERDUTY_API_TOKEN rejected" in error
    assert TOKEN not in caplog.text


@pytest.mark.parametrize("status", [429, 500])
def test_pd_other_failure_error_unchanged(fake, fake_pd, pd, tp, status, caplog):
    assert _sync_error(status, caplog, fake_pd, pd, tp) == f"GET /services: HTTP {status}"


def test_pd_network_error(fake, tp, caplog):
    caplog.set_level("INFO", logger="ingest")
    assert sync_once(PagerDutyClient("http://127.0.0.1:1", TOKEN, timeout=1), tp) is None
    assert fake.writes() == []


def test_auth_header_and_logs_created(fake, fake_pd, pd, tp, caplog):
    fake_pd.services = [svc("Logged", "T")]
    caplog.set_level("INFO", logger="ingest")
    sync_once(pd, tp)
    assert fake_pd.auth == [f"Token token={TOKEN}"]
    events = [r.getMessage() for r in caplog.records]
    assert "pagerduty.service_created" in events and "pagerduty.sync_done" in events


def test_config():
    base = {"TIDEPOOL_API_URL": "http://x"}
    c = Config.from_env(base)
    assert c.pagerduty_sync_hour_utc == 2 and c.pagerduty_api_token is None
    c = Config.from_env({**base, "PAGERDUTY_API_TOKEN": "  tok \n", "INGEST_PD_SYNC_HOUR_UTC": "0"})
    assert c.pagerduty_api_token == "tok" and c.pagerduty_sync_hour_utc == 0
    with pytest.raises(ConfigError):
        Config.from_env({**base, "INGEST_PD_SYNC_HOUR_UTC": "24"})


def test_seconds_until_next():
    d = lambda h, m=0: datetime(2026, 1, 1, h, m, tzinfo=UTC)  # noqa: E731
    assert seconds_until_next(2, d(1)) == 3600
    assert seconds_until_next(2, d(2)) == 86400
    assert seconds_until_next(2, d(3)) == 23 * 3600
    assert seconds_until_next(0, d(23, 30)) == 1800


def test_start_sync_runs_at_startup_and_stops(fake, fake_pd, pd, tp):
    fake_pd.services = [svc("Boot", "T")]
    stop = start_sync(pd, tp, 2, now=lambda: datetime(2026, 1, 1, 1, tzinfo=UTC))
    end = time.monotonic() + 3
    while time.monotonic() < end and "Boot" not in names(fake):
        time.sleep(0.01)
    stop.set()
    assert "Boot" in names(fake)


def test_disabled_skipped_and_counted(fake, fake_pd, pd, tp, caplog):
    fake_pd.services = [
        svc("Off", "T", status="disabled"),
        svc("Off2", "T", status="Disabled"),
        svc("Off3", "T", status=" disabled "),
        svc("On", "T", status="active"),
    ]
    caplog.set_level("INFO", logger="ingest")
    counts = sync_once(pd, tp)
    assert counts == {"seen": 4, "created": 1, "existing": 0, "failed": 0, "skipped_disabled": 3}
    assert "On" in names(fake) and not {"Off", "Off2", "Off3"} & set(names(fake))
    done = [r for r in caplog.records if r.getMessage() == "pagerduty.sync_done"]
    assert done and done[0].fields["skipped_disabled"] == 3


def test_disabled_already_in_tidepool_counts_as_skipped(fake, fake_pd, pd, tp):
    fake_pd.services = [svc("Old", "T")]
    sync_once(pd, tp)
    fake_pd.services = [svc("Old", "T", status="disabled")]
    counts = sync_once(pd, tp)
    assert counts["skipped_disabled"] == 1 and counts["existing"] == 0 and counts["seen"] == 1


@pytest.mark.parametrize("status", [None, 5, "active", "warning", ""])
def test_missing_or_odd_status_is_created(fake, fake_pd, pd, tp, status):
    fake_pd.services = [svc("Odd", "T", status=status), svc("NoStatus", "T")]
    counts = sync_once(pd, tp)
    assert counts["created"] == 2 and counts["skipped_disabled"] == 0
