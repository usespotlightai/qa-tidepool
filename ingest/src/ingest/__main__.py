from __future__ import annotations

import logging
import signal
import sys
import threading
from types import FrameType

from .config import Config, ConfigError
from .logging_ import log, setup_logging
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
    store = Store(config.db_path)
    server = make_server(config, store, TidepoolClient(config.api_url))

    def stop(signum: int, _frame: FrameType | None) -> None:
        log("signal", signal=signum)
        # shutdown() blocks until serve_forever exits, so it must not run on this thread.
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log("startup", port=server.server_address[1], api_url=config.api_url)
    server.serve_forever()
    server.server_close()
    store.close()
    log("shutdown")
    return 0


if __name__ == "__main__":
    sys.exit(main())
