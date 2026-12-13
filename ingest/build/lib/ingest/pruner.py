from __future__ import annotations

import logging
import threading
import time

from .logging_ import log
from .store import Store


def prune_once(store: Store, retention_days: int) -> None:
    started = time.monotonic()
    try:
        deleted = store.prune_resolved(retention_days)
        remaining = store.count()
    except Exception as e:  # any failure is logged; it must not kill the pruner thread
        log("store.prune_failed", level=logging.WARNING, error=str(e))
        return
    log(
        "store.pruned",
        deleted=deleted,
        retention_days=retention_days,
        remaining=remaining,
        duration_ms=round((time.monotonic() - started) * 1000),
    )


def start_pruner(store: Store, retention_days: int, interval_s: float) -> threading.Event:
    """Prune now and then every `interval_s` on a daemon thread; set the returned event to stop."""
    stop = threading.Event()

    def run() -> None:
        while True:
            prune_once(store, retention_days)
            if stop.wait(interval_s):
                return

    threading.Thread(target=run, name="pruner", daemon=True).start()
    return stop
