from __future__ import annotations

import threading

from . import __version__

CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"
SOURCES = ("alertmanager", "grafana", "pagerduty")
REASONS = (
    "secret_unset",
    "missing_signature",
    "bad_signature",
    "invalid_json",
    "bad_shape",
    "body_too_large",
    "invalid_content_length",
)
COUNTERS = (
    ("processed", "Alerts that opened or resolved an incident."),
    (
        "ignored",
        "Alerts ignored (duplicate, unknown fingerprint, no service, rejected by the API).",
    ),
    ("failed", "Alerts not recorded because the Tidepool API failed in a retryable way."),
)


def _escape_label(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


class Metrics:
    """In-memory per-source alert counters; they reset when the process restarts."""

    def __init__(self, version: str = __version__) -> None:
        self._version = version
        self._lock = threading.Lock()
        self._counts = {(name, s): 0 for name, _ in COUNTERS for s in SOURCES}
        self._rejected = {(s, r): 0 for s in SOURCES for r in REASONS}

    def add(self, source: str, processed: int, ignored: int, failed: int) -> None:
        with self._lock:
            for name, n in (("processed", processed), ("ignored", ignored), ("failed", failed)):
                self._counts[(name, source)] = self._counts.get((name, source), 0) + n

    def reject(self, source: str, reason: str) -> None:
        with self._lock:
            self._rejected[(source, reason)] = self._rejected.get((source, reason), 0) + 1

    def render(self) -> str:
        with self._lock:
            counts = dict(self._counts)
            rejected = dict(self._rejected)
        lines = []
        for name, help_text in COUNTERS:
            metric = f"ingest_alerts_{name}_total"
            lines.append(f"# HELP {metric} {help_text}")
            lines.append(f"# TYPE {metric} counter")
            for (n, source), value in sorted(counts.items()):
                if n == name:
                    lines.append(f'{metric}{{source="{source}"}} {value}')
        lines.append(
            "# HELP ingest_webhooks_rejected_total Webhooks rejected, by source and reason."
        )
        lines.append("# TYPE ingest_webhooks_rejected_total counter")
        for (source, reason), value in sorted(rejected.items()):
            lines.append(
                f'ingest_webhooks_rejected_total{{source="{_escape_label(source)}",'
                f'reason="{_escape_label(reason)}"}} {value}'
            )
        lines.append(
            "# HELP ingest_build_info Build information about the running ingest;"
            " the value is always 1."
        )
        lines.append("# TYPE ingest_build_info gauge")
        lines.append(f'ingest_build_info{{version="{_escape_label(self._version)}"}} 1')
        return "\n".join(lines) + "\n"
