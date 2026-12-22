from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import __version__
from .config import Config
from .handler import normalize_status, process_payload
from .logging_ import log
from .mapping import pagerduty_alert
from .metrics import CONTENT_TYPE, Metrics
from .signature import verify_pagerduty
from .store import Store
from .tidepool import TidepoolClient

SOURCES = {
    "/webhooks/alertmanager": "alertmanager",
    "/webhooks/grafana": "grafana",
    "/webhooks/pagerduty": "pagerduty",
}


def _route(target: str) -> str:
    return urllib.parse.urlsplit(target).path


_UA_MAX = 200


def _clean_ua(value: str | None) -> str | None:
    return value[:_UA_MAX] if value else None


_RECEIVER_MAX = 200


def _clean_receiver(value: object) -> str | None:
    return value[:_RECEIVER_MAX] if isinstance(value, str) and value else None


def _allow_for(path: str) -> str:
    if path in SOURCES:
        return "POST"
    if path in ("/healthz", "/metrics"):
        return "GET, HEAD"
    return ""


_NO_STORE = {"Cache-Control": "no-store"}


def make_server(config: Config, store: Store, client: TidepoolClient) -> ThreadingHTTPServer:
    lock = threading.Lock()
    metrics = Metrics()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            pass

        @property
        def route(self) -> str:
            return _route(self.path)

        def _send(
            self, status: int, payload: dict[str, Any], headers: dict[str, str] | None = None
        ) -> None:
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
            self._status = status

        def _send_405(self, payload: dict[str, Any]) -> None:
            self._send(405, payload, {"Allow": _allow_for(self.route)})

        def _send_text(self, status: int, text: str, content_type: str) -> None:
            data = text.encode()
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
            self._status = status

        def _timed(self, fn: Any) -> None:
            start = time.monotonic()
            self._status = 500
            try:
                fn()
            finally:
                log(
                    "http.request",
                    method=self.command,
                    path=self.route,
                    status=self._status,
                    duration_ms=round((time.monotonic() - start) * 1000, 1),
                    user_agent=_clean_ua(self.headers.get("User-Agent")),
                )

        def do_GET(self) -> None:
            self._timed(self._get)

        def do_HEAD(self) -> None:
            self._timed(self._get)

        def do_POST(self) -> None:
            self._timed(self._post)

        def do_PUT(self) -> None:
            self._timed(lambda: self._send_405({"error": "method not allowed"}))

        do_DELETE = do_PATCH = do_PUT

        def _get(self) -> None:
            if self.route == "/healthz":
                try:
                    open_fingerprints = store.count_open()
                except sqlite3.Error:
                    self._send(
                        503,
                        {"status": "db unavailable", "version": __version__},
                        headers=_NO_STORE,
                    )
                else:
                    self._send(
                        200,
                        {
                            "status": "ok",
                            "open_fingerprints": open_fingerprints,
                            "version": __version__,
                        },
                        headers=_NO_STORE,
                    )
            elif self.route == "/metrics":
                self._send_text(200, metrics.render(), CONTENT_TYPE)
            elif self.route in SOURCES:
                self._send_405({"error": "method not allowed"})
            else:
                self._send(404, {"error": "not found"})

        def _reject(self, source: str, reason: str, status: int, body: dict) -> None:
            log("webhook.rejected", level=logging.WARNING, source=source, reason=reason)
            metrics.reject(source, reason)
            self._send(status, body)

        def _post(self) -> None:
            source = SOURCES.get(self.route)
            if source is None:
                if self.route in ("/healthz", "/metrics"):
                    self._send_405({"error": "method not allowed"})
                else:
                    self._send(404, {"error": "not found"})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = -1
            if length < 0:
                self._reject(
                    source, "invalid_content_length", 400, {"error": "invalid content length"}
                )
                return
            if length > config.max_body_bytes:
                self._reject(source, "body_too_large", 413, {"error": "body too large"})
                return
            raw = self.rfile.read(length)
            if source == "pagerduty":
                secret = config.pagerduty_webhook_secret
                if secret is None:
                    self._reject(
                        source,
                        "secret_unset",
                        503,
                        {"error": "pagerduty webhook secret not configured"},
                    )
                    return
                signature = self.headers.get("X-PagerDuty-Signature")
                if not verify_pagerduty(secret, raw, signature):
                    reason = "bad_signature" if signature else "missing_signature"
                    self._reject(source, reason, 401, {"error": "invalid signature"})
                    return
            try:
                body = json.loads(raw)
            except ValueError:
                self._reject(source, "invalid_json", 400, {"error": "body is not valid JSON"})
                return
            if source == "pagerduty":
                converted = pagerduty_alert(body)
                if converted is None:
                    self._reject(
                        source,
                        "bad_shape",
                        400,
                        {"error": "body must be a PagerDuty v3 webhook event"},
                    )
                    return
                event_type, converted_alert = converted
                if converted_alert is None:
                    log("webhook.received", source=source, alerts=1, firing=0, resolved=0)
                    log("alert.ignored", reason="unsupported_event", event_type=event_type)
                    metrics.add(source, 0, 1, 0)
                    self._send(202, {"processed": 0, "ignored": 1})
                    return
                body = {"alerts": [converted_alert]}
            alerts = body.get("alerts") if isinstance(body, dict) else None
            if not isinstance(alerts, list):
                self._reject(
                    source,
                    "bad_shape",
                    400,
                    {"error": "body must be an object with an alerts array"},
                )
                return
            bad = next((i for i, a in enumerate(alerts) if not isinstance(a, dict)), None)
            if bad is not None:
                self._reject(
                    source,
                    "bad_shape",
                    400,
                    {"error": f"alerts[{bad}] must be an object"},
                )
                return
            firing = sum(normalize_status(a.get("status")) == "firing" for a in alerts)
            resolved = sum(normalize_status(a.get("status")) == "resolved" for a in alerts)
            received = {"alerts": len(alerts), "firing": firing, "resolved": resolved}
            if source == "alertmanager":
                received["receiver"] = _clean_receiver(body.get("receiver"))
            log("webhook.received", source=source, **received)
            processed, ignored, failures = process_payload(
                source,
                body,
                store,
                client,
                lock,
                config.default_service_id,
                config.default_severity,
            )
            metrics.add(source, processed, ignored, failures)
            if failures:
                self._send(
                    502,
                    {
                        "error": "tidepool api unavailable",
                        "processed": processed,
                        "ignored": ignored,
                    },
                )
            else:
                self._send(200, {"processed": processed, "ignored": ignored})

    server = ThreadingHTTPServer((config.host, config.port), Handler)
    server.daemon_threads = True
    server.metrics = metrics  # type: ignore[attr-defined]
    return server
