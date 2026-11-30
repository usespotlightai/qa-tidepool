from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass


class ConfigError(ValueError):
    pass


def _int(env: Mapping[str, str], name: str, default: int | None) -> int | None:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        raise ConfigError(f"{name} must be an integer, got {raw!r}") from None
    if value <= 0:
        raise ConfigError(f"{name} must be positive, got {value}")
    return value


@dataclass(frozen=True)
class Config:
    api_url: str
    port: int
    db_path: str
    default_service_id: int | None

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Config:
        env = os.environ if env is None else env
        api_url = (env.get("TIDEPOOL_API_URL") or "").strip().rstrip("/")
        if not api_url:
            raise ConfigError("TIDEPOOL_API_URL is required")
        port = _int(env, "INGEST_PORT", 8080)
        assert port is not None
        return cls(
            api_url=api_url,
            port=port,
            db_path=env.get("INGEST_DB_PATH") or "ingest.sqlite",
            default_service_id=_int(env, "INGEST_DEFAULT_SERVICE_ID", None),
        )
