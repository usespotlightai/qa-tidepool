from __future__ import annotations

from collections.abc import Mapping
from typing import Any

TITLE_LIMIT = 200

_SEVERITY = {
    "critical": "SEV1",
    "error": "SEV2",
    "high": "SEV2",
    "warning": "SEV3",
    "info": "SEV4",
    "low": "SEV4",
}


def resolve_service(
    labels: Mapping[str, Any], services: list[dict[str, Any]] | None, default_id: int | None
) -> int | None:
    """Return the service id; `services` may be a callable-free list or None if not needed."""
    raw = labels.get("tidepool_service_id")
    if raw is not None:
        try:
            value = int(str(raw).strip())
            if value > 0:
                return value
        except ValueError:
            pass
    name = labels.get("service")
    if isinstance(name, str) and name.strip() and services:
        wanted = name.strip().lower()
        for s in services:
            if str(s.get("name", "")).strip().lower() == wanted and isinstance(s.get("id"), int):
                return s["id"]
    return default_id


def needs_services(labels: Mapping[str, Any]) -> bool:
    raw = labels.get("tidepool_service_id")
    if raw is not None:
        try:
            if int(str(raw).strip()) > 0:
                return False
        except ValueError:
            pass
    name = labels.get("service")
    return isinstance(name, str) and bool(name.strip())


def map_severity(labels: Mapping[str, Any]) -> str:
    raw = labels.get("severity")
    if isinstance(raw, str):
        return _SEVERITY.get(raw.strip().lower(), "SEV3")
    return "SEV3"


def map_title(labels: Mapping[str, Any], annotations: Mapping[str, Any], fingerprint: str) -> str:
    for source, key in ((annotations, "summary"), (labels, "alertname")):
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:TITLE_LIMIT].strip()
    return f"Alert {fingerprint}"[:TITLE_LIMIT]
