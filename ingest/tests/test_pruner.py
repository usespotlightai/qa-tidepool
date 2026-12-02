from __future__ import annotations

import sqlite3
import time
from datetime import UTC, datetime, timedelta

from ingest.pruner import start_pruner


def _wait(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.01)
    return False


def test_pruner_prunes_and_stops(store):
    store.record_open("fp", 1, 1, "grafana")
    store.mark_resolved("fp")
    old = (datetime.now(UTC) - timedelta(days=90)).isoformat(timespec="seconds")
    store._db.execute("UPDATE alert_incidents SET updated_at = ?", (old,))
    stop = start_pruner(store, 30, 0.01)
    assert _wait(lambda: store.count() == 0)
    stop.set()


def test_pruner_survives_sqlite_error(store, caplog):
    calls = []

    def boom(days):
        calls.append(days)
        raise sqlite3.OperationalError("disk I/O error")

    store.prune_resolved = boom
    caplog.set_level("WARNING", logger="ingest")
    stop = start_pruner(store, 30, 0.01)
    assert _wait(lambda: len(calls) >= 2)
    stop.set()
    assert any(r.getMessage() == "store.prune_failed" for r in caplog.records)


def test_pruner_survives_non_sqlite_error(store, caplog):
    calls = []

    def boom(days):
        calls.append(days)
        raise OSError("EFS gone")

    store.prune_resolved = boom
    caplog.set_level("WARNING", logger="ingest")
    stop = start_pruner(store, 30, 0.01)
    assert _wait(lambda: len(calls) >= 2)
    stop.set()
    assert any(r.getMessage() == "store.prune_failed" for r in caplog.records)
