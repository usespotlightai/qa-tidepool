from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from . import USER_AGENT
from .logging_ import log
from .tidepool import AlreadyDone, ApiError, TidepoolClient

UNASSIGNED = "unassigned"
PAGE_LIMIT = 100
MAX_PAGES = 100


class PagerDutyError(Exception):
    pass


class PagerDutyClient:
    def __init__(self, base_url: str, token: str, timeout: float = 10) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _get(self, path: str) -> Any:
        req = urllib.request.Request(self.base_url + path)
        req.add_header("Authorization", f"Token token={self.token}")
        req.add_header("Accept", "application/json")
        req.add_header("User-Agent", USER_AGENT)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise PagerDutyError(
                    f"GET /services: HTTP {e.code} (PAGERDUTY_API_TOKEN rejected: rotate the token)"
                ) from None
            raise PagerDutyError(f"GET /services: HTTP {e.code}") from None
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise PagerDutyError(f"GET /services: {type(e).__name__}") from None

    def list_services(self) -> list[dict[str, Any]]:
        services: list[dict[str, Any]] = []
        for _ in range(MAX_PAGES):
            body = self._get(f"/services?limit={PAGE_LIMIT}&offset={len(services)}&include[]=teams")
            if not isinstance(body, dict) or not isinstance(body.get("services"), list):
                raise PagerDutyError("GET /services: unexpected response")
            services.extend(s for s in body["services"] if isinstance(s, dict))
            if not body.get("more") or not body["services"]:
                return services
        log("pagerduty.sync_page_cap", level=logging.WARNING, max_pages=MAX_PAGES)
        return services


def _key(name: str) -> str:
    return name.strip().casefold()


def _is_disabled(svc: dict[str, Any]) -> bool:
    status = svc.get("status")
    return isinstance(status, str) and status.strip().casefold() == "disabled"


def _owner_team(svc: dict[str, Any]) -> tuple[str, int]:
    teams = svc.get("teams")
    teams = teams if isinstance(teams, list) else []
    first = teams[0].get("summary") if teams and isinstance(teams[0], dict) else None
    owner = first.strip() if isinstance(first, str) else ""
    return owner or UNASSIGNED, len(teams)


def sync_once(pd: PagerDutyClient, tp: TidepoolClient) -> dict[str, int] | None:
    started = time.monotonic()
    try:
        pd_services = pd.list_services()
        existing = {_key(s["name"]) for s in tp.list_services() if isinstance(s.get("name"), str)}
    except (PagerDutyError, ApiError) as e:
        log("pagerduty.sync_failed", level=logging.WARNING, error=str(e))
        return None
    except Exception as e:  # must not kill the sync thread
        log("pagerduty.sync_failed", level=logging.WARNING, error=f"{type(e).__name__}: {e}")
        return None
    counts = {"seen": 0, "created": 0, "existing": 0, "failed": 0, "skipped_disabled": 0}
    for svc in pd_services:
        name = svc.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        counts["seen"] += 1
        if _is_disabled(svc):
            counts["skipped_disabled"] += 1
            continue
        key = _key(name)
        if key in existing:
            counts["existing"] += 1
            continue
        existing.add(key)
        owner, team_count = _owner_team(svc)
        try:
            created = tp.create_service(name.strip(), owner)
        except AlreadyDone:
            counts["existing"] += 1
            continue
        except ApiError as e:
            counts["failed"] += 1
            log(
                "pagerduty.service_failed",
                level=logging.WARNING,
                name=name.strip(),
                error=str(e),
            )
            continue
        counts["created"] += 1
        log(
            "pagerduty.service_created",
            name=name.strip(),
            owner_team=owner,
            teams=team_count,
            tidepool_id=created.get("id"),
        )
    log("pagerduty.sync_done", **counts, duration_ms=round((time.monotonic() - started) * 1000))
    return counts


def seconds_until_next(hour_utc: int, now: datetime) -> float:
    now = now.astimezone(UTC)
    target = now.replace(hour=hour_utc, minute=0, second=0, microsecond=0)
    if target <= now:
        target += timedelta(days=1)
    return (target - now).total_seconds()


def start_sync(
    pd: PagerDutyClient,
    tp: TidepoolClient,
    hour_utc: int,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> threading.Event:
    """Sync now, then daily at `hour_utc` on a daemon thread; set the returned event to stop."""
    stop = threading.Event()

    def run() -> None:
        while True:
            sync_once(pd, tp)
            if stop.wait(seconds_until_next(hour_utc, now())):
                return

    threading.Thread(target=run, name="pagerduty-sync", daemon=True).start()
    return stop
