from __future__ import annotations

import threading

CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"
SOURCES = ("alertmanager", "grafana", "pagerduty")
COUNTERS = (
    ("processed", "Alerts that opened or resolved an incident."),
    (
        "ignored",
        "Alerts ignored (duplicate, unknown fingerprint, no service, rejected by the API).",
    ),
    ("failed", "Alerts not recorded because the Tidepool API failed in a retryable way."),
)


class Metrics:
    """In-memory per-source alert counters; they reset when the process restarts."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counts = {(name, s): 0 for name, _ in COUNTERS for s in SOURCES}

    def add(self, source: str, processed: int, ignored: int, failed: int) -> None:
        with self._lock:
            for name, n in (("processed", processed), ("ignored", ignored), ("failed", failed)):
                self._counts[(name, source)] = self._counts.get((name, source), 0) + n

    def render(self) -> str:
        with self._lock:
            counts = dict(self._counts)
        lines = []
        for name, help_text in COUNTERS:
            metric = f"ingest_alerts_{name}_total"
            lines.append(f"# HELP {metric} {help_text}")
            lines.append(f"# TYPE {metric} counter")
            for (n, source), value in sorted(counts.items()):
                if n == name:
                    lines.append(f'{metric}{{source="{source}"}} {value}')
        return "\n".join(lines) + "\n"
