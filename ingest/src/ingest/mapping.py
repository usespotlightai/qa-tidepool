from __future__ import annotations

from collections.abc import Mapping
from typing import Any

TITLE_LIMIT = 200
NOTE_LIMIT = 2000
TRANSITION_NOTE_LIMIT = 1000

_SEVERITY = {
    "critical": "SEV1",
    "error": "SEV2",
    "high": "SEV2",
    "warning": "SEV3",
    "info": "SEV4",
    "low": "SEV4",
    "major": "SEV2",
    "medium": "SEV3",
    "minor": "SEV4",
    "sev1": "SEV1",
    "sev2": "SEV2",
    "sev3": "SEV3",
    "sev4": "SEV4",
    "p1": "SEV1",
    "p2": "SEV2",
    "p3": "SEV3",
    "p4": "SEV4",
}


def _positive_int(raw: Any) -> int | None:
    try:
        value = int(str(raw).strip())
    except ValueError:
        return None
    return value if value > 0 else None


def resolve_service(
    labels: Mapping[str, Any], services: list[dict[str, Any]] | None, default_id: int | None
) -> int | None:
    """Return the service id; `services` may be a callable-free list or None if not needed."""
    raw = labels.get("tidepool_service_id")
    if raw is not None:
        value = _positive_int(raw)
        if value is not None:
            return value
    name = labels.get("service")
    if isinstance(name, str) and name.strip() and services:
        wanted = name.strip().lower()
        for s in services:
            if str(s.get("name", "")).strip().lower() == wanted and isinstance(s.get("id"), int):
                return s["id"]
    return default_id


def invalid_service_id(labels: Mapping[str, Any]) -> str | None:
    """The raw `tidepool_service_id` label when it is set but not a positive whole number.

    An empty or whitespace-only value counts as absent.
    """
    raw = labels.get("tidepool_service_id")
    if raw is None or not str(raw).strip() or _positive_int(raw) is not None:
        return None
    return str(raw)


def needs_services(labels: Mapping[str, Any]) -> bool:
    raw = labels.get("tidepool_service_id")
    if raw is not None and _positive_int(raw) is not None:
        return False
    name = labels.get("service")
    return isinstance(name, str) and bool(name.strip())


def map_severity(labels: Mapping[str, Any], default: str = "SEV3") -> str:
    raw = labels.get("severity")
    if isinstance(raw, str):
        return _SEVERITY.get(raw.strip().lower(), default)
    return default


def unmapped_severity(labels: Mapping[str, Any]) -> str | None:
    """The raw `severity` label when present but not recognised (so it maps to the default)."""
    raw = labels.get("severity")
    if isinstance(raw, str) and raw.strip().lower() not in _SEVERITY:
        return raw
    return None


def _one_line(value: str) -> str:
    """Collapse runs of whitespace to single spaces."""
    return " ".join(value.split())


def map_title(labels: Mapping[str, Any], annotations: Mapping[str, Any], fingerprint: str) -> str:
    for source, key in ((annotations, "summary"), (labels, "alertname")):
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return _one_line(value)[:TITLE_LIMIT].strip()
    return _one_line(f"Alert {fingerprint}")[:TITLE_LIMIT].strip()


def _utf16_len(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def _cut_utf16(value: str, limit: int) -> str:
    """Cut to `limit` UTF-16 units without splitting a surrogate pair; trailing space dropped."""
    units = value.encode("utf-16-le")[: limit * 2]
    return units.decode("utf-16-le", errors="ignore").strip()


def map_description(annotations: Mapping[str, Any]) -> str | None:
    """The `description` annotation, trimmed and cut to the API's note limit; None if empty.

    The API counts UTF-16 code units, so the cut is made in those and never splits a surrogate pair.
    """
    value = annotations.get("description")
    if not isinstance(value, str) or not value.strip():
        return None
    return _cut_utf16(value.strip(), NOTE_LIMIT)


def source_url(generator_url: Any) -> str | None:
    """The trimmed `generatorURL` when it is a one-line string, else None."""
    if not isinstance(generator_url, str):
        return None
    url = generator_url.strip()
    return url if url and len(url.splitlines()) == 1 else None


def map_first_note(annotations: Mapping[str, Any], generator_url: Any) -> tuple[str | None, bool]:
    """The first timeline note: the description, then `Source: <url>` on its own line.

    The whole note stays within NOTE_LIMIT: the description is shortened, never the Source line.
    Returns (note or None, whether a usable URL was dropped because it alone exceeds the limit).
    """
    description = map_description(annotations)
    url = source_url(generator_url)
    if url is None:
        return description, False
    source = f"Source: {url}"
    room = NOTE_LIMIT - _utf16_len(source) - 1
    if room < 0:
        return description, True
    if description is None:
        return source, False
    description = _cut_utf16(description, room)
    return (f"{description}\n{source}" if description else source), False


_PD_STATUS = {
    "incident.triggered": "firing",
    "incident.acknowledged": "acknowledged",
    "incident.resolved": "resolved",
}
_PD_PRIORITY = {"p1": "critical", "p2": "error", "p3": "warning", "p4": "info", "p5": "info"}
_PD_URGENCY = {"high": "error", "low": "warning"}


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def pagerduty_alert(body: Any) -> tuple[str, dict[str, Any] | None] | None:
    """Convert a PagerDuty v3 webhook body into an alert dict for `process_payload`.

    Returns None for a body that is not a v3 event, else (event_type, alert); the alert is None
    for an event type that is not handled.
    """
    event = body.get("event") if isinstance(body, dict) else None
    event_type = event.get("event_type") if isinstance(event, dict) else None
    data = event.get("data") if isinstance(event, dict) else None
    if not isinstance(event_type, str) or not isinstance(data, dict):
        return None
    status = _PD_STATUS.get(event_type)
    if status is None:
        return event_type, None
    raw_id = data.get("id")
    incident_id = (
        str(raw_id) if isinstance(raw_id, int) and not isinstance(raw_id, bool) else _text(raw_id)
    )
    incident_id = incident_id.strip()
    if not incident_id:
        return event_type, {"status": status, "fingerprint": "", "labels": {}, "annotations": {}}
    priority = data.get("priority")
    severity = _PD_PRIORITY.get(
        _text(priority.get("summary") if isinstance(priority, dict) else None).lower()
    )
    if severity is None:
        severity = _PD_URGENCY.get(_text(data.get("urgency")).lower())
    labels: dict[str, Any] = {}
    if severity:
        labels["severity"] = severity
    service = data.get("service")
    service_name = _text(service.get("summary") if isinstance(service, dict) else None)
    if service_name:
        labels["service"] = service_name
    title = _text(data.get("title")) or f"PagerDuty incident {incident_id}"
    return event_type, {
        "status": status,
        "fingerprint": f"pagerduty:{incident_id}",
        "labels": labels,
        "annotations": {"summary": title},
    }
