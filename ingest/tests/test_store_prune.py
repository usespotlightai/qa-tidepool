from __future__ import annotations

import threading
from datetime import UTC, datetime, timedelta


def _age(store, fp: str, days: int) -> None:
    ts = (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec="seconds")
    store._db.execute("UPDATE alert_incidents SET updated_at = ? WHERE fingerprint = ?", (ts, fp))


def _resolved(store, fp: str, days: int) -> None:
    store.record_open(fp, 1, 1, "grafana")
    store.mark_resolved(fp)
    _age(store, fp, days)


def test_old_resolved_deleted_recent_kept(store):
    _resolved(store, "old", 40)
    _resolved(store, "new", 5)
    assert store.prune_resolved(30) == 1
    assert store.get("old") is None
    assert store.get("new") is not None


def test_old_open_row_is_kept(store):
    store.record_open("open", 1, 1, "grafana")
    _age(store, "open", 400)
    assert store.prune_resolved(30) == 0
    assert store.get("open").state == "open"


def test_reopened_row_is_kept(store):
    _resolved(store, "fp", 90)
    store.record_open("fp", 2, 1, "grafana")
    assert store.prune_resolved(30) == 0
    assert store.get("fp").incident_id == 2


def test_batches_and_releases_guard(store):
    for i in range(5):
        _resolved(store, f"fp{i}", 60)
    seen = []
    real = store._db
    orig_guard = store._guard

    class Spy:
        def __enter__(self):
            seen.append(orig_guard.locked())
            return orig_guard.__enter__()

        def __exit__(self, *a):
            return orig_guard.__exit__(*a)

    store._guard = Spy()
    assert store.prune_resolved(30, batch=2) == 5
    store._guard = orig_guard
    assert len(seen) == 3  # 2 + 2 + 1: one guard acquisition per batch
    assert store._db is real
    assert store.count() == 0


def test_other_thread_can_read_between_batches(store):
    for i in range(4):
        _resolved(store, f"fp{i}", 60)
    _resolved(store, "keep", 1)
    got = []

    def reader():
        got.append(store.get("keep"))

    t = threading.Thread(target=reader)
    t.start()
    store.prune_resolved(30, batch=1)
    t.join(5)
    assert got and got[0] is not None
