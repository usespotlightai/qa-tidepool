from __future__ import annotations

import functools
import hashlib
import json
import logging
import threading
from typing import Any

from .logging_ import log
from .mapping import (
    TRANSITION_NOTE_LIMIT,
    invalid_service_id,
    map_first_note,
    map_severity,
    map_title,
    needs_services,
    resolve_service,
    unmapped_severity,
)
from .store import Store
from .tidepool import AlreadyDone, ApiError, Permanent, Retryable, TidepoolClient


def normalize_status(value: Any) -> str | None:
    return value.strip().lower() if isinstance(value, str) else None


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def process_payload(
    source: str,
    body: dict[str, Any],
    store: Store,
    client: TidepoolClient,
    lock: threading.Lock,
    default_service_id: int | None = None,
    default_severity: str = "SEV3",
) -> tuple[int, int, int]:
    """Returns (processed, ignored, retryable_failures)."""
    processed = ignored = failures = 0
    for alert in body["alerts"]:
        with lock:
            try:
                outcome = _one(source, alert, store, client, default_service_id, default_severity)
            except Retryable as e:
                log(
                    "api.error",
                    logging.ERROR,
                    op=e.op,
                    status=e.status,
                    error=e.detail,
                    retryable=True,
                )
                failures += 1
                continue
            except ApiError as e:
                log(
                    "api.error",
                    logging.ERROR,
                    op=e.op,
                    status=e.status,
                    error=e.detail,
                    retryable=False,
                )
                outcome = False
        if outcome:
            processed += 1
        else:
            ignored += 1
    return processed, ignored, failures


def _fingerprint(source: str, alert: dict[str, Any], labels: dict[str, Any]) -> str | None:
    """The alert's own fingerprint, else a stable one derived from source + labels + generatorURL.

    Grafana rules in one folder often share every label (alertname is the rule group's), so labels
    alone merged unrelated rules into one incident. The generatorURL is the rule's view URL, which
    tells them apart. Annotations are templated and differ between notifications and in the resolve,
    so they are not part of the identity.
    """
    fp = alert.get("fingerprint")
    fp = fp.strip() if isinstance(fp, str) else ""
    if fp:
        return fp
    if not labels:
        return None
    generator = alert.get("generatorURL")
    identity = {"labels": labels, "generator": generator if isinstance(generator, str) else ""}
    canonical = json.dumps(identity, sort_keys=True, separators=(",", ":"), default=str)
    digest = hashlib.sha256(f"{source}\n{canonical}".encode()).hexdigest()
    fp = f"derived:{digest}"
    log("alert.fingerprint_derived", logging.WARNING, fingerprint=fp, source=source)
    return fp


_SOURCE_NAMES = {"alertmanager": "Alertmanager", "grafana": "Grafana", "pagerduty": "PagerDuty"}


def _resolved_note(source: str, fp: str) -> str:
    """The timeline note sent with an auto-resolve, naming the source and the stored fingerprint.

    Fingerprints are sender-controlled, so a long one is cut (with an ellipsis) to keep the note
    within the API's transition-note limit; a 400 there would leave the incident open. The API
    counts UTF-16 code units, so the cut is made in those and never splits a surrogate pair.
    """
    prefix = f"Resolved by {_SOURCE_NAMES.get(source, source.capitalize())} alert "
    note = prefix + fp
    if len(note.encode("utf-16-le")) // 2 <= TRANSITION_NOTE_LIMIT:
        return note
    room = TRANSITION_NOTE_LIMIT - len(prefix.encode("utf-16-le")) // 2 - 1
    cut = fp.encode("utf-16-le")[: room * 2].decode("utf-16-le", errors="ignore")
    return prefix + cut + "\u2026"


_HEARTBEAT_ALERTS = ("Watchdog", "InfoInhibitor")


def _ignore(reason: str, **fields: object) -> bool:
    log("alert.ignored", reason=reason, **fields)
    return False


def _one(
    source: str,
    alert: dict[str, Any],
    store: Store,
    client: TidepoolClient,
    default_service_id: int | None,
    default_severity: str = "SEV3",
) -> bool:
    labels = _dict(alert.get("labels"))
    if labels.get("alertname") in _HEARTBEAT_ALERTS:
        return _ignore("heartbeat")
    fp = _fingerprint(source, alert, labels)
    if fp is None:
        return _ignore("no_fingerprint")
    status = alert.get("status")
    norm = normalize_status(status)
    annotations = _dict(alert.get("annotations"))
    row = store.get(fp)

    if norm == "firing":
        if row and row.state == "open":
            return _ignore("duplicate", fingerprint=fp, incident_id=row.incident_id)
        bad_id = invalid_service_id(labels)
        if bad_id is not None:
            log(
                "alert.service_id_invalid",
                logging.WARNING,
                source=source,
                fingerprint=fp,
                value=bad_id[:200],
            )
        services = client.list_services() if needs_services(labels) else None
        service_id = resolve_service(labels, services, default_service_id)
        if service_id is None:
            return _ignore(
                "no_service",
                fingerprint=fp,
                service=labels.get("service"),
                tidepool_service_id=labels.get("tidepool_service_id"),
            )
        severity = map_severity(labels, default_severity)
        label = unmapped_severity(labels)
        if label is not None:
            log("alert.severity_unmapped", logging.WARNING, source=source, label=label)
        try:
            incident_id = client.create_incident(
                service_id, map_title(labels, annotations, fp), severity
            )
        except AlreadyDone as e:
            # 409 on create_incident is the archived-service check; a second 409 path would need
            # additional logic to distinguish between the two.
            log("api.error", logging.ERROR, op=e.op, status=e.status, retryable=False)
            return _ignore(
                "service_archived", fingerprint=fp, service_id=service_id, status=e.status
            )
        except Permanent as e:
            log("api.error", logging.ERROR, op=e.op, status=e.status, retryable=False)
            return _ignore("api_rejected", fingerprint=fp, status=e.status)
        store.record_open(fp, incident_id, service_id, source)
        note, url_dropped = map_first_note(annotations, alert.get("generatorURL"))
        if url_dropped:
            log(
                "incident.source_url_too_long",
                logging.WARNING,
                incident_id=incident_id,
                fingerprint=fp,
                length=len(str(alert.get("generatorURL")).strip()),
            )
        if note:
            # Best-effort: the row is already open, so a redelivery would not retry the note.
            try:
                client.add_note(incident_id, note)
            except ApiError as e:
                log(
                    "incident.note_failed",
                    logging.WARNING,
                    incident_id=incident_id,
                    fingerprint=fp,
                    op=e.op,
                    status=e.status,
                    retryable=isinstance(e, Retryable),
                )
        # Best-effort, separate from the note: a failure of one must not skip the other.
        try:
            client.set_tags(incident_id, [f"source:{source}"])
        except ApiError as e:
            log(
                "incident.tag_failed",
                logging.WARNING,
                incident_id=incident_id,
                fingerprint=fp,
                op=e.op,
                status=e.status,
                retryable=isinstance(e, Retryable),
                source=source,
            )
        log(
            "incident.opened",
            fingerprint=fp,
            incident_id=incident_id,
            service_id=service_id,
            severity=severity,
            source=source,
        )
        return True

    if norm == "acknowledged":
        if row is None or row.state != "open":
            return _ignore("unknown_fingerprint", fingerprint=fp)
        try:
            client.acknowledge(row.incident_id)
        except AlreadyDone:
            pass
        except Permanent as e:
            if e.status != 404:
                raise
            log("incident.missing", logging.WARNING, fingerprint=fp, incident_id=row.incident_id)
            return _ignore("incident_missing", fingerprint=fp, incident_id=row.incident_id)
        log("incident.acknowledged", fingerprint=fp, incident_id=row.incident_id, actor="ingest")
        return True

    if norm == "resolved":
        if row is None or row.state != "open":
            return _ignore("unknown_fingerprint", fingerprint=fp)
        try:
            note = _resolved_note(source, fp)
            # The note rides on the resolve, so the API records it only if this call resolved it.
            for step in (client.acknowledge, functools.partial(client.resolve, note=note)):
                try:
                    step(row.incident_id)
                except AlreadyDone:
                    pass
        except Permanent as e:
            if e.status != 404:
                raise
            log("incident.missing", logging.WARNING, fingerprint=fp, incident_id=row.incident_id)
        store.mark_resolved(fp)
        log(
            "incident.resolved",
            fingerprint=fp,
            incident_id=row.incident_id,
            source=source,
            actor="ingest",
        )
        return True

    return _ignore("bad_status", fingerprint=fp, status=status)
