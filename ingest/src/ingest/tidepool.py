from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from typing import Any

from . import USER_AGENT

ACTOR = "ingest"


class ApiError(Exception):
    def __init__(self, op: str, status: int | None, detail: str = "") -> None:
        super().__init__(f"{op}: {status or detail}")
        self.op = op
        self.status = status
        self.detail = detail


class AlreadyDone(ApiError):
    """409: the incident is already in the requested state."""


class Permanent(ApiError):
    """Other 4xx: retrying will not help."""


class Retryable(ApiError):
    """5xx, 429, network error or timeout."""


class TidepoolClient:
    def __init__(self, base_url: str, timeout: float = 10, services_ttl: float = 60) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.services_ttl = services_ttl
        self._services: tuple[float, list[dict[str, Any]]] | None = None
        self._lock = threading.Lock()

    def _request(
        self,
        op: str,
        method: str,
        path: str,
        body: object | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base_url + path, data=data, method=method)
        req.add_header("User-Agent", USER_AGENT)
        if headers:
            for key, value in headers.items():
                req.add_header(key, value)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as e:
            if e.code == 409:
                raise AlreadyDone(op, 409) from None
            if e.code == 429 or e.code >= 500:
                raise Retryable(op, e.code) from None
            raise Permanent(op, e.code) from None
        except (urllib.error.URLError, TimeoutError, OSError, ConnectionError) as e:
            raise Retryable(op, None, str(e)) from None
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            raise Retryable(op, None, "invalid JSON from API") from None

    def list_services(self) -> list[dict[str, Any]]:
        with self._lock:
            if self._services and time.monotonic() - self._services[0] < self.services_ttl:
                return self._services[1]
        result = self._request("list_services", "GET", "/services")
        services = [s for s in result if isinstance(s, dict)] if isinstance(result, list) else []
        with self._lock:
            self._services = (time.monotonic(), services)
        return services

    def create_service(self, name: str, owner_team: str) -> dict[str, Any]:
        out = self._request(
            "create_service", "POST", "/services", {"name": name, "owner_team": owner_team}
        )
        with self._lock:
            self._services = None
        if not isinstance(out, dict):
            raise Retryable("create_service", None, "response was not an object")
        return out

    def create_incident(self, service_id: int, title: str, severity: str) -> int:
        out = self._request(
            "create_incident",
            "POST",
            "/incidents",
            {"service_id": service_id, "title": title, "severity": severity},
        )
        if not isinstance(out, dict) or not isinstance(out.get("id"), int):
            raise Retryable("create_incident", None, "response had no incident id")
        return out["id"]

    def add_note(self, incident_id: int, body: str) -> None:
        self._request(
            "add_note",
            "POST",
            f"/incidents/{incident_id}/timeline",
            {"body": body, "author": "tidepool-ingest"},
        )

    def set_tags(self, incident_id: int, tags: list[str]) -> None:
        self._request("set_tags", "PUT", f"/incidents/{incident_id}/tags", {"tags": tags})

    def acknowledge(self, incident_id: int) -> None:
        headers = {"X-Tidepool-User": ACTOR}
        self._request("acknowledge", "POST", f"/incidents/{incident_id}/acknowledge", {}, headers)

    def resolve(self, incident_id: int, note: str | None = None) -> None:
        body = {} if note is None else {"note": note}
        headers = {"X-Tidepool-User": ACTOR}
        self._request("resolve", "POST", f"/incidents/{incident_id}/resolve", body, headers)
