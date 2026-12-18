from __future__ import annotations

import logging
import signal
import sys
import threading
from types import FrameType

from .config import Config, ConfigError, check_db_dir
from .logging_ import log, setup_logging
from .pagerduty_sync import PagerDutyClient, start_sync
from .pruner import start_pruner
from .server import make_server
from .store import Store
from .tidepool import TidepoolClient


def main() -> int:
    setup_logging()
    try:
        config = Config.from_env()
    except ConfigError as e:
        log("startup.failed", level=logging.ERROR, error=str(e))
        return 2
    setup_logging(config.log_level)
    try:
        check_db_dir(config.db_path)
    except ConfigError as e:
        log("startup.failed", level=logging.ERROR, error=str(e), path=config.db_path)
        return 2
    store = Store(config.db_path)
    stop_pruner: threading.Event | None = None
    if config.retention_days:
        stop_pruner = start_pruner(store, config.retention_days, config.prune_interval_s)
    else:
        log("store.prune_disabled")
    if config.pagerduty_webhook_secret is None:
        log(
            "pagerduty.secret_missing",
            level=logging.WARNING,
            detail="pagerduty webhook disabled: PAGERDUTY_WEBHOOK_SECRET is not set",
        )
    tidepool = TidepoolClient(
        config.api_url, timeout=config.api_timeout_s, services_ttl=config.services_cache_s
    )
    log("config.services_cache", seconds=config.services_cache_s)
    log("config.api_timeout", seconds=config.api_timeout_s)
    log("config.max_body", bytes=config.max_body_bytes)
    stop_sync: threading.Event | None = None
    if config.pagerduty_api_token:
        stop_sync = start_sync(
            PagerDutyClient(config.pagerduty_api_url, config.pagerduty_api_token),
            tidepool,
            config.pagerduty_sync_hour_utc,
        )
    else:
        log(
            "pagerduty.sync_disabled",
            level=logging.WARNING,
            detail="pagerduty service sync disabled: PAGERDUTY_API_TOKEN is not set",
        )
    server = make_server(config, store, tidepool)

    def stop(signum: int, _frame: FrameType | None) -> None:
        log("signal", signal=signal.Signals(signum).name)
        # shutdown() blocks until serve_forever exits, so it must not run on this thread.
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    startup_fields = {
        "host": server.server_address[0],
        "port": server.server_address[1],
        "api_url": config.api_url,
        "retention_days": config.retention_days,
        "pagerduty_sync_hour_utc": config.pagerduty_sync_hour_utc if stop_sync else None,
    }
    if config.log_level <= logging.INFO:
        startup_fields["log_level"] = logging.getLevelName(config.log_level).lower()
    if config.default_severity != "SEV3":
        startup_fields["default_severity"] = config.default_severity
    log("startup", **startup_fields)
    server.serve_forever()
    server.server_close()
    if stop_pruner is not None:
        stop_pruner.set()
    if stop_sync is not None:
        stop_sync.set()
    store.close()
    log("shutdown")
    return 0


if __name__ == "__main__":
    sys.exit(main())
