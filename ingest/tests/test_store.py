from __future__ import annotations

from ingest.store import Row, Store


def _created_at(store, fp: str) -> str:
    return store._db.execute(
        "SELECT created_at FROM alert_incidents WHERE fingerprint = ?", (fp,)
    ).fetchone()[0]


def test_get_unknown_returns_none(store):
    assert store.get("nope") is None


def test_record_open_then_get(store):
    store.record_open("fp", 7, 2, "grafana")
    assert store.get("fp") == Row("fp", 7, 2, "open", "grafana")


def test_counts(store):
    assert store.count() == 0
    assert store.count_open() == 0
    store.record_open("a", 1, 1, "grafana")
    store.record_open("b", 2, 1, "grafana")
    assert (store.count(), store.count_open()) == (2, 2)
    store.mark_resolved("a")
    assert (store.count(), store.count_open()) == (2, 1)


def test_mark_resolved_keeps_other_fields(store):
    store.record_open("fp", 7, 2, "grafana")
    store.mark_resolved("fp")
    assert store.get("fp") == Row("fp", 7, 2, "resolved", "grafana")


def test_mark_resolved_unknown_is_noop(store):
    store.mark_resolved("nope")
    assert store.count() == 0
    assert store.get("nope") is None


def test_reopen_resolved_fingerprint(store):
    store.record_open("fp", 7, 2, "grafana")
    store.mark_resolved("fp")
    assert store.count_open() == 0
    store._db.execute(
        "UPDATE alert_incidents SET created_at = '2000-01-01T00:00:00+00:00'"
        " WHERE fingerprint = 'fp'"
    )
    store.record_open("fp", 8, 3, "pagerduty")
    assert store.get("fp") == Row("fp", 8, 3, "open", "pagerduty")
    assert store.count() == 1
    assert store.count_open() == 1
    assert _created_at(store, "fp") != "2000-01-01T00:00:00+00:00"


def test_reopen_open_fingerprint_overwrites(store):
    store.record_open("fp", 7, 2, "grafana")
    store.record_open("fp", 9, 4, "pagerduty")
    assert store.get("fp") == Row("fp", 9, 4, "open", "pagerduty")
    assert store.count() == 1


def test_second_store_sees_rows(store, tmp_path):
    store.record_open("a", 1, 1, "grafana")
    store.record_open("b", 2, 3, "pagerduty")
    store.mark_resolved("b")
    other = Store(str(tmp_path / "ingest.sqlite"))
    try:
        assert other.get("a") == Row("a", 1, 1, "open", "grafana")
        assert other.get("b") == Row("b", 2, 3, "resolved", "pagerduty")
        assert (other.count(), other.count_open()) == (2, 1)
    finally:
        other.close()
