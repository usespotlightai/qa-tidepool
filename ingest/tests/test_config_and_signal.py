from __future__ import annotations

import json
import os
import select
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import alert, payload, post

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
        {"TIDEPOOL_API_URL": "http://x", "INGEST_PORT": "x"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_DEFAULT_SERVICE_ID": "0"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_PORT": "70000"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_PORT": "65536"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": "loud"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": "warn"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": "10"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_DEFAULT_SEVERITY": "SEV5"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_DEFAULT_SEVERITY": "critical"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_DEFAULT_SEVERITY": "P1"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_HOST": "localhost"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_HOST": "::1"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_HOST": "999.1.1.1"},
        {"TIDEPOOL_API_URL": "http://x", "INGEST_HOST": "x"},
        {"TIDEPOOL_API_URL": "http://x", "PAGERDUTY_API_URL": "api.pagerduty.com"},
        {"TIDEPOOL_API_URL": "http://x", "PAGERDUTY_API_URL": "ftp://pd"},
    ],
)
def test_bad_config(env):
    with pytest.raises(ConfigError):
        Config.from_env(env)


@pytest.mark.parametrize(
    "url", ["api:3000", "localhost:3000", "ftp://x", "http://", "https:///path", "//x"]
)
def test_api_url_needs_http_scheme(url):
    with pytest.raises(ConfigError, match="TIDEPOOL_API_URL"):
        Config.from_env({"TIDEPOOL_API_URL": url})


@pytest.mark.parametrize(
    "url,want",
    [("HTTPS://api:3000/", "HTTPS://api:3000"), ("http://api:3000", "http://api:3000")],
)
def test_api_url_accepted(url, want):
    assert Config.from_env({"TIDEPOOL_API_URL": url}).api_url == want


def test_ingest_port_boundaries():
    assert Config.from_env(_env(INGEST_PORT="65535")).port == 65535
    with pytest.raises(ConfigError):
        Config.from_env(_env(INGEST_PORT="0"))


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _read_event(proc, event, timeout=10.0):
    """Read stdout lines until the JSON log line for `event`; bounded by `timeout`.

    The pipe must be unbuffered (bufsize=0) so select() sees every pending line.
    """
    deadline = time.monotonic() + timeout
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([proc.stdout], [], [], remaining)[0]:
            raise AssertionError(f"no {event!r} log line within {timeout}s")
        line = proc.stdout.readline()
        if not line:
            raise AssertionError(f"process exited before logging {event!r}")
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if rec.get("event") == event:
            return rec


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGINT])
def test_signal_exits_cleanly_and_logs_name(tmp_path, fake, sig):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),  # config rejects 0, so ask the OS for a free port
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        _read_event(proc, "startup")  # signal handlers are installed before this line
        # let startup's own log write finish: a handler logging inside it re-enters stdout
        time.sleep(0.3)
        proc.send_signal(sig)
        assert _read_event(proc, "signal")["signal"] == sig.name
        assert proc.wait(timeout=10) == 0
        assert b'"event": "shutdown"' in proc.stdout.read()
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()


def _env(**kw):
    return {"TIDEPOOL_API_URL": "http://x", **kw}


def test_retention_default_and_off_switch():
    assert Config.from_env(_env()).retention_days == 30
    assert Config.from_env(_env(INGEST_RETENTION_DAYS="")).retention_days == 30
    assert Config.from_env(_env(INGEST_RETENTION_DAYS="0")).retention_days is None
    assert Config.from_env(_env(INGEST_RETENTION_DAYS="7")).retention_days == 7


@pytest.mark.parametrize(
    "extra",
    [
        {"INGEST_RETENTION_DAYS": "-1"},
        {"INGEST_RETENTION_DAYS": "abc"},
        {"INGEST_PRUNE_INTERVAL_SECONDS": "0"},
        {"INGEST_SERVICES_CACHE_SECONDS": "-1"},
        {"INGEST_SERVICES_CACHE_SECONDS": "abc"},
        {"INGEST_API_TIMEOUT_SECONDS": "0"},
        {"INGEST_API_TIMEOUT_SECONDS": "-1"},
        {"INGEST_API_TIMEOUT_SECONDS": "abc"},
        {"INGEST_API_TIMEOUT_SECONDS": "2.5"},
    ],
)
def test_bad_retention_config(extra):
    with pytest.raises(ConfigError):
        Config.from_env(_env(**extra))


def test_services_cache_default_and_off_switch():
    assert Config.from_env(_env()).services_cache_s == 60
    assert Config.from_env(_env(INGEST_SERVICES_CACHE_SECONDS="")).services_cache_s == 60
    assert Config.from_env(_env(INGEST_SERVICES_CACHE_SECONDS="0")).services_cache_s == 0
    assert Config.from_env(_env(INGEST_SERVICES_CACHE_SECONDS="5")).services_cache_s == 5


def test_api_timeout_default_and_override():
    assert Config.from_env(_env()).api_timeout_s == 10
    assert Config.from_env(_env(INGEST_API_TIMEOUT_SECONDS="")).api_timeout_s == 10
    assert Config.from_env(_env(INGEST_API_TIMEOUT_SECONDS="3")).api_timeout_s == 3


def test_api_timeout_env_reaches_client(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "t.sqlite"),
        "INGEST_API_TIMEOUT_SECONDS": "1",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "config.api_timeout")["seconds"] == 1
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.stdout.close()


def test_services_cache_env_reaches_client(tmp_path, fake):
    """INGEST_SERVICES_CACHE_SECONDS=0: a service added after startup matches by name at once."""
    src = str(Path(__file__).resolve().parents[1] / "src")
    port = _free_port()
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(port),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
        "INGEST_SERVICES_CACHE_SECONDS": "0",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "config.services_cache")["seconds"] == 0
        _read_event(proc, "startup")
        base = f"http://127.0.0.1:{port}"
        a = alert("a", service="Billing")
        del a["labels"]["tidepool_service_id"]
        assert post(base, "/webhooks/alertmanager", payload(a)) == (
            200,
            {"processed": 0, "ignored": 1},
        )
        fake.services.append({"id": 3, "name": "Billing"})
        assert post(base, "/webhooks/alertmanager", payload(a))[1]["processed"] == 1
        assert [i["service_id"] for i in fake.incidents.values()] == [3]
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.stdout.close()


@pytest.mark.parametrize(
    "value,expected", [(None, None), ("", None), ("  ", None), (" abc ", "abc")]
)
def test_pagerduty_secret_env(value, expected):
    env = {"TIDEPOOL_API_URL": "http://x"}
    if value is not None:
        env["PAGERDUTY_WEBHOOK_SECRET"] = value
    assert Config.from_env(env).pagerduty_webhook_secret == expected


def test_max_body_default_and_override():
    assert Config.from_env(_env()).max_body_bytes == 1048576
    assert Config.from_env(_env(INGEST_MAX_BODY_BYTES=" ")).max_body_bytes == 1048576
    assert Config.from_env(_env(INGEST_MAX_BODY_BYTES="100")).max_body_bytes == 100


@pytest.mark.parametrize("value", ["abc", "0", "-1", "1.5"])
def test_bad_max_body(value):
    with pytest.raises(ConfigError, match="INGEST_MAX_BODY_BYTES"):
        Config.from_env(_env(INGEST_MAX_BODY_BYTES=value))


def test_startup_failed_on_invalid_max_body(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
        "INGEST_MAX_BODY_BYTES": "0",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "startup.failed")
        assert proc.wait(timeout=10) == 2
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()


def test_startup_failed_on_invalid_log_level(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
        "INGEST_LOG_LEVEL": "bogus",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "startup.failed")
        assert proc.wait(timeout=10) == 2
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()


def test_startup_failed_on_invalid_default_severity(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
        "INGEST_DEFAULT_SEVERITY": "SEV9",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "startup.failed")
        assert proc.wait(timeout=10) == 2
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()


@pytest.mark.parametrize(
    "value,expected",
    [
        (None, "0.0.0.0"),
        ("", "0.0.0.0"),
        ("  ", "0.0.0.0"),
        ("127.0.0.1", "127.0.0.1"),
        (" 127.0.0.1 ", "127.0.0.1"),
    ],
)
def test_host_env(value, expected):
    env = _env()
    if value is not None:
        env["INGEST_HOST"] = value
    assert Config.from_env(env).host == expected


@pytest.mark.parametrize("value", ["localhost", "::1", "999.1.1.1", "x"])
def test_bad_host(value):
    with pytest.raises(ConfigError, match="INGEST_HOST must be an IPv4 address"):
        Config.from_env(_env(INGEST_HOST=value))


@pytest.mark.parametrize("host,expected", [(None, "0.0.0.0"), ("127.0.0.1", "127.0.0.1")])
def test_startup_logs_host(tmp_path, fake, host, expected):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
    }
    env.pop("INGEST_HOST", None)
    if host is not None:
        env["INGEST_HOST"] = host
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert _read_event(proc, "startup")["host"] == expected
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.stdout.close()


def test_startup_failed_on_invalid_host(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": str(tmp_path / "s.sqlite"),
        "INGEST_HOST": "bogus",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"], env=env, stdout=subprocess.PIPE, bufsize=0
    )
    try:
        assert "INGEST_HOST" in _read_event(proc, "startup.failed")["error"]
        assert proc.wait(timeout=10) == 2
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()


def test_startup_failed_on_missing_db_dir(tmp_path, fake):
    src = str(Path(__file__).resolve().parents[1] / "src")
    db_path = str(tmp_path / "missing" / "s.sqlite")
    env = {
        **os.environ,
        "PYTHONPATH": src,
        "TIDEPOOL_API_URL": fake.url,
        "INGEST_PORT": str(_free_port()),
        "INGEST_DB_PATH": db_path,
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "ingest"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
    )
    try:
        rec = _read_event(proc, "startup.failed")
        assert rec["level"] == "error"
        assert rec["path"] == db_path
        assert str(tmp_path / "missing") in rec["error"]
        assert proc.wait(timeout=10) == 2
        assert b"Traceback" not in proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()
        proc.stderr.close()


def test_pagerduty_api_url_accepts_http_and_https():
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x", "PAGERDUTY_API_URL": "http://pd:9/"})
    assert c.pagerduty_api_url == "http://pd:9"
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x"})
    assert c.pagerduty_api_url == "https://api.pagerduty.com"
