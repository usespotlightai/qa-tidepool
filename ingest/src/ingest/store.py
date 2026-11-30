from __future__ import annotations

import sqlite3
import threading
from dataclasses import dataclass
from datetime import UTC, datetime

SCHEMA = """
CREATE TABLE IF NOT EXISTS alert_incidents (
  fingerprint TEXT PRIMARY KEY,
  incident_id INTEGER NOT NULL,
  service_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved')),
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
"""


@dataclass(frozen=True)
class Row:
    fingerprint: str
    incident_id: int
    service_id: int
    state: str
    source: str


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class Store:
    def __init__(self, path: str) -> None:
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._guard = threading.Lock()
        self._db.execute(SCHEMA)

    def get(self, fingerprint: str) -> Row | None:
        with self._guard:
            r = self._db.execute(
                "SELECT fingerprint, incident_id, service_id, state, source"
                " FROM alert_incidents WHERE fingerprint = ?",
                (fingerprint,),
            ).fetchone()
        return Row(*r) if r else None

    def record_open(self, fingerprint: str, incident_id: int, service_id: int, source: str) -> None:
        now = _now()
        with self._guard:
            self._db.execute(
                "INSERT INTO alert_incidents"
                " (fingerprint, incident_id, service_id, state, source, created_at, updated_at)"
                " VALUES (?, ?, ?, 'open', ?, ?, ?)"
                " ON CONFLICT(fingerprint) DO UPDATE SET incident_id = excluded.incident_id,"
                " service_id = excluded.service_id, state = 'open', source = excluded.source,"
                " created_at = excluded.created_at, updated_at = excluded.updated_at",
                (fingerprint, incident_id, service_id, source, now, now),
            )

    def mark_resolved(self, fingerprint: str) -> None:
        with self._guard:
            self._db.execute(
                "UPDATE alert_incidents SET state = 'resolved', updated_at = ?"
                " WHERE fingerprint = ?",
                (_now(), fingerprint),
            )

    def count(self) -> int:
        with self._guard:
            return self._db.execute("SELECT COUNT(*) FROM alert_incidents").fetchone()[0]

    def ping(self) -> bool:
        try:
            with self._guard:
                self._db.execute("SELECT 1").fetchone()
            return True
        except sqlite3.Error:
            return False

    def close(self) -> None:
        with self._guard:
            self._db.close()
