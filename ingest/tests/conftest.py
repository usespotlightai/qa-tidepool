from __future__ import annotations

import json
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from ingest.config import Config
from ingest.server import make_server
from ingest.store import Store
from ingest.tidepool import TidepoolClient


class FakeTidepool:
    """In-process stand-in for the Tidepool API, copying the real transition rules."""

    def __init__(self) -> None:
        self.services = [{"id": 1, "name": "API"}, {"id": 2, "name": "Checkout"}]
        self.incidents: dict[int, dict[str, Any]] = {}
        self.requests: list[tuple[str, str]] = []
        self.user_agents: list[str | None] = []
        self.users: list[str | None] = []
        self.failures: list[Any] = []
        self.archived_services: set[int] = set()
        self.lock = threading.Lock()
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a: Any) -> None:
                pass

            def _reply(self, status: int, payload: Any) -> None:
                self._reply_raw(status, json.dumps(payload).encode())

            def _reply_raw(self, status: int, data: bytes) -> None:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _handle(self) -> None:
                if self.path == "/":
                    # Ingest never requests the root. Something else on the host (a port
                    # scanner) probes random local ports and would pollute `requests`.
                    self._reply(404, {"error": "not found"})
                    return
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n) if n else b""
                with fake.lock:
                    fake.requests.append((self.command, self.path))
                    fake.user_agents.append(self.headers.get("User-Agent"))
                    fake.users.append(self.headers.get("X-Tidepool-User"))
                    fail = fake.failures.pop(0) if fake.failures else None
                    if fail == "drop":
                        self.connection.close()
                        return
                    if isinstance(fail, tuple) and fail[0] == "body":
                        self._reply_raw(200, fail[1])
                        return
                    if fail:
                        self._reply(fail, {"error": "injected"})
                        return
                    self._route(raw)

            def _note(self, inc: dict[str, Any], note: str | None) -> None:
                if note is not None:
                    inc.setdefault("timeline", []).append({"body": note.strip(), "author": None})

            def _route(self, raw: bytes) -> None:
                parts = self.path.strip("/").split("/")
                if self.command == "GET" and parts == ["services"]:
                    self._reply(200, fake.services)
                elif self.command == "POST" and parts == ["services"]:
                    body = json.loads(raw)
                    key = body["name"].strip().lower()
                    if any(x["name"].strip().lower() == key for x in fake.services):
                        self._reply(409, {"error": "service name already in use"})
                        return
                    svc = {"id": max(x["id"] for x in fake.services) + 1, **body}
                    fake.services.append(svc)
                    self._reply(201, svc)
                elif self.command == "POST" and parts == ["incidents"]:
                    body = json.loads(raw)
                    service_id = body["service_id"]
                    if service_id in fake.archived_services:
                        self._reply(409, {"error": f"service {service_id} is archived"})
                        return
                    if service_id not in [s["id"] for s in fake.services]:
                        self._reply(400, {"error": "unknown service"})
                        return
                    iid = len(fake.incidents) + 1
                    fake.incidents[iid] = {"id": iid, "status": "triggered", **body}
                    self._reply(201, fake.incidents[iid])
                elif self.command == "PUT" and len(parts) == 3 and parts[2] == "tags":
                    inc = fake.incidents.get(int(parts[1]))
                    if inc is None:
                        self._reply(404, {"error": "not found"})
                        return
                    body = json.loads(raw)
                    if (
                        not isinstance(body, dict)
                        or set(body) != {"tags"}
                        or not isinstance(body["tags"], list)
                    ):
                        self._reply(400, {"error": "invalid body"})
                        return
                    inc["tags"] = body["tags"]
                    self._reply(200, inc)
                elif self.command == "POST" and len(parts) == 3 and parts[2] == "timeline":
                    inc = fake.incidents.get(int(parts[1]))
                    if inc is None:
                        self._reply(404, {"error": "not found"})
                        return
                    body = json.loads(raw)
                    # Like the API: trimmed, 1-2000 UTF-16 code units.
                    if not 1 <= len(body["body"].strip().encode("utf-16-le")) // 2 <= 2000:
                        self._reply(400, {"error": "invalid body"})
                        return
                    note = {"body": body["body"], "author": body.get("author")}
                    inc.setdefault("timeline", []).append(note)
                    self._reply(201, note)
                elif self.command == "POST" and len(parts) == 3 and parts[0] == "incidents":
                    inc = fake.incidents.get(int(parts[1]))
                    body = json.loads(raw) if raw.strip() else {}
                    note = body.get("note") if isinstance(body, dict) else None
                    if inc is None:
                        self._reply(404, {"error": "not found"})
                    # Like the API: strict body, optional note trimmed to 1-1000 UTF-16 code units,
                    # checked before the state; the note is recorded only with the transition.
                    elif (
                        not isinstance(body, dict)
                        or set(body) - {"note"}
                        or "note" in body
                        and not (
                            isinstance(note, str)
                            and 1 <= len(note.strip().encode("utf-16-le")) // 2 <= 1000
                        )
                    ):
                        self._reply(400, {"error": "invalid body"})
                    elif inc["status"] == "resolved":
                        self._reply(409, {"error": "incident already resolved"})
                    elif parts[2] == "acknowledge":
                        if inc["status"] != "triggered":
                            self._reply(409, {"error": "incident already acknowledged"})
                        else:
                            inc["status"] = "acknowledged"
                            self._note(inc, note)
                            self._reply(200, inc)
                    elif inc["status"] == "triggered" and inc["severity"] != "SEV4":
                        self._reply(409, {"error": "cannot resolve a triggered incident"})
                    else:
                        inc["status"] = "resolved"
                        self._note(inc, note)
                        self._reply(200, inc)
                else:
                    self._reply(404, {"error": "not found"})

            do_GET = do_POST = do_PUT = _handle

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
        ).start()

    def fail_next(self, *statuses: Any) -> None:
        self.failures.extend(statuses)

    def writes(self) -> list[tuple[str, str]]:
        return [r for r in self.requests if r[0] == "POST"]

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class FakePagerDuty:
    """Serves GET /services in pages of `page_size` and records auth and User-Agent headers."""

    def __init__(self, services: list[dict[str, Any]], page_size: int = 100) -> None:
        self.services = services
        self.page_size = page_size
        self.auth: list[str | None] = []
        self.user_agents: list[str | None] = []
        self.status: int | None = None
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a: Any) -> None:
                pass

            def do_GET(self) -> None:
                fake.auth.append(self.headers.get("Authorization"))
                fake.user_agents.append(self.headers.get("User-Agent"))
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                offset = int(q.get("offset", ["0"])[0])
                if fake.status:
                    data, code = b"{}", fake.status
                else:
                    page = fake.services[offset : offset + fake.page_size]
                    more = offset + fake.page_size < len(fake.services)
                    data, code = json.dumps({"services": page, "more": more}).encode(), 200
                self.send_response(code)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
        ).start()

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def fake_pd():
    f = FakePagerDuty([])
    yield f
    f.close()


@pytest.fixture
def fake():
    f = FakeTidepool()
    yield f
    f.close()


@pytest.fixture
def store(tmp_path):
    s = Store(str(tmp_path / "ingest.sqlite"))
    yield s
    s.close()


@pytest.fixture
def make_ingest(fake, store):
    servers = []

    def build(
        default_service_id: int | None = None,
        pagerduty_secret: str | None = None,
        services_ttl: float = 60,
        default_severity: str = "SEV3",
        max_body_bytes: int = 1048576,
    ):
        cfg = Config(
            fake.url,
            0,
            ":memory:",
            default_service_id,
            pagerduty_webhook_secret=pagerduty_secret,
            default_severity=default_severity,
            max_body_bytes=max_body_bytes,
        )
        client = TidepoolClient(fake.url, timeout=2, services_ttl=services_ttl)
        srv = make_server(cfg, store, client)
        threading.Thread(
            target=srv.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
        ).start()
        servers.append(srv)
        return f"http://127.0.0.1:{srv.server_address[1]}"

    yield build
    for s in servers:
        s.shutdown()
        s.server_close()


@pytest.fixture
def ingest(make_ingest):
    return make_ingest()


def post(
    base: str, path: str, body: Any, raw: bool = False, headers: dict[str, str] | None = None
) -> tuple[int, Any]:
    data = body if raw else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, method="POST", headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def alert(fp: str = "fp1", status: str = "firing", **labels: str) -> dict[str, Any]:
    base = {"alertname": "HighLatency", "severity": "critical", "tidepool_service_id": "1"}
    base.update(labels)
    return {
        "status": status,
        "labels": base,
        "annotations": {"summary": "Latency is high"},
        "fingerprint": fp,
        "startsAt": "2026-01-01T00:00:00Z",
    }


def payload(*alerts: dict[str, Any]) -> dict[str, Any]:
    return {"version": "4", "alerts": list(alerts)}
