from __future__ import annotations

import ipaddress
import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urlsplit


class ConfigError(ValueError):
    pass


def check_db_dir(db_path: str) -> None:
    """Raise ConfigError unless the directory that will hold db_path exists and is writable."""
    parent = os.path.dirname(os.path.abspath(db_path))
    if not os.path.exists(parent):
        raise ConfigError(f"INGEST_DB_PATH directory {parent} does not exist")
    if not os.path.isdir(parent):
        raise ConfigError(f"INGEST_DB_PATH directory {parent} is not a directory")
    # SQLite creates its journal/WAL files beside the database, so it needs write and search.
    if not os.access(parent, os.W_OK | os.X_OK):
        raise ConfigError(f"INGEST_DB_PATH directory {parent} is not writable")


def _int(
    env: Mapping[str, str], name: str, default: int | None, allow_zero: bool = False
) -> int | None:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        raise ConfigError(f"{name} must be an integer, got {raw!r}") from None
    if value < 0 or (value == 0 and not allow_zero):
        kind = "non-negative" if allow_zero else "positive"
        raise ConfigError(f"{name} must be {kind}, got {value}")
    return value


def _log_level(env: Mapping[str, str]) -> int:
    raw = env.get("INGEST_LOG_LEVEL")
    if raw is None or raw.strip() == "":
        return logging.INFO
    value = raw.strip().lower()
    level_map = {
        "debug": logging.DEBUG,
        "info": logging.INFO,
        "warning": logging.WARNING,
        "error": logging.ERROR,
    }
    if value not in level_map:
        msg = f"INGEST_LOG_LEVEL must be one of debug, info, warning, error, got {raw!r}"
        raise ConfigError(msg)
    return level_map[value]


def _default_severity(env: Mapping[str, str]) -> str:
    raw = env.get("INGEST_DEFAULT_SEVERITY")
    if raw is None or raw.strip() == "":
        return "SEV3"
    value = raw.strip().upper()
    if value not in ("SEV1", "SEV2", "SEV3", "SEV4"):
        msg = f"INGEST_DEFAULT_SEVERITY must be one of SEV1, SEV2, SEV3, SEV4, got {raw!r}"
        raise ConfigError(msg)
    return value


def _host(env: Mapping[str, str]) -> str:
    raw = env.get("INGEST_HOST")
    if raw is None or raw.strip() == "":
        return "0.0.0.0"
    value = raw.strip()
    try:
        ipaddress.IPv4Address(value)
    except ValueError:
        raise ConfigError(f"INGEST_HOST must be an IPv4 address, got {raw!r}") from None
    return value


@dataclass(frozen=True)
class Config:
    api_url: str
    port: int
    db_path: str
    default_service_id: int | None
    retention_days: int | None = None
    prune_interval_s: int = 3600
    pagerduty_webhook_secret: str | None = None
    pagerduty_api_token: str | None = None
    pagerduty_sync_hour_utc: int = 2
    pagerduty_api_url: str = "https://api.pagerduty.com"
    services_cache_s: int = 60
    api_timeout_s: int = 10
    log_level: int = logging.INFO
    default_severity: str = "SEV3"
    max_body_bytes: int = 1048576
    host: str = "0.0.0.0"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Config:
        env = os.environ if env is None else env
        api_url = (env.get("TIDEPOOL_API_URL") or "").strip().rstrip("/")
        if not api_url:
            raise ConfigError("TIDEPOOL_API_URL is required")
        parts = urlsplit(api_url)
        if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
            raise ConfigError(
                f"TIDEPOOL_API_URL must start with http:// or https://, got {api_url!r}"
            )
        pagerduty_api_url = (
            (env.get("PAGERDUTY_API_URL") or "").strip().rstrip("/") or "https://api.pagerduty.com"
        )
        pd_parts = urlsplit(pagerduty_api_url)
        if pd_parts.scheme.lower() not in ("http", "https") or not pd_parts.hostname:
            raise ConfigError(
                f"PAGERDUTY_API_URL must start with http:// or https://, got {pagerduty_api_url!r}"
            )
        port = _int(env, "INGEST_PORT", 8080)
        assert port is not None
        if port > 65535:
            raise ConfigError(f"INGEST_PORT must be 1-65535, got {port}")
        retention_days = _int(env, "INGEST_RETENTION_DAYS", 30, allow_zero=True)
        prune_interval_s = _int(env, "INGEST_PRUNE_INTERVAL_SECONDS", 3600)
        assert prune_interval_s is not None
        sync_hour = _int(env, "INGEST_PD_SYNC_HOUR_UTC", 2, allow_zero=True)
        assert sync_hour is not None
        if sync_hour > 23:
            raise ConfigError(f"INGEST_PD_SYNC_HOUR_UTC must be 0-23, got {sync_hour}")
        services_cache_s = _int(env, "INGEST_SERVICES_CACHE_SECONDS", 60, allow_zero=True)
        assert services_cache_s is not None
        api_timeout_s = _int(env, "INGEST_API_TIMEOUT_SECONDS", 10)
        assert api_timeout_s is not None
        max_body = _int(env, "INGEST_MAX_BODY_BYTES", 1048576)
        assert max_body is not None
        log_level = _log_level(env)
        default_severity = _default_severity(env)
        host = _host(env)
        return cls(
            api_url=api_url,
            port=port,
            db_path=env.get("INGEST_DB_PATH") or "ingest.sqlite",
            default_service_id=_int(env, "INGEST_DEFAULT_SERVICE_ID", None),
            retention_days=retention_days or None,
            prune_interval_s=prune_interval_s,
            pagerduty_webhook_secret=(env.get("PAGERDUTY_WEBHOOK_SECRET") or "").strip() or None,
            pagerduty_api_token=(env.get("PAGERDUTY_API_TOKEN") or "").strip() or None,
            pagerduty_sync_hour_utc=sync_hour,
            pagerduty_api_url=pagerduty_api_url,
            services_cache_s=services_cache_s,
            api_timeout_s=api_timeout_s,
            log_level=log_level,
            default_severity=default_severity,
            max_body_bytes=max_body,
            host=host,
        )
