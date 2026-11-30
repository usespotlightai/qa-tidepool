from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

from ingest.config import Config, ConfigError


def test_defaults():
    c = Config.from_env({"TIDEPOOL_API_URL": "http://api:3000/"})
    assert (c.api_url, c.port, c.db_path, c.default_service_id) == (
        "http://api:3000",
        8080,
        "ingest.sqlite",
        None,
    )


@pytest.mark.parametrize(
    "env",
    [
        {},
        {"TIDEPOOL_API_URL": "u", "INGEST_PORT": "x"},
        {"TIDEPOOL_API_URL": "u", "INGEST_DEFAULT_SERVICE_ID": "0"},
    ],
)
def test_bad_config(env):
    with pytest.raises(ConfigError):
        Config.from_env(env)


def test_sigterm_exits_cleanly(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": "18089",
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
    }
    proc = subprocess.Popen([sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE)
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen("http://127.0.0.1:18089/healthz", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        proc.send_signal(signal.SIGTERM)
        assert proc.wait(timeout=5) == 0
        assert b'"event": "shutdown"' in proc.stdout.read()
    finally:
        if proc.poll() is None:
            proc.kill()
