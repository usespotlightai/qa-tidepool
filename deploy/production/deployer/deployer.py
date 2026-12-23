"""Deploys main when Spotlight says a pull request merged. Holds pull requests during a freeze."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import subprocess
import threading
import time
import urllib.parse
import urllib.request
from collections import OrderedDict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

TOLERANCE_SECONDS = 300
MAX_BODY = 1 << 20
SERVICES = ["api", "web", "ingest", "probe"]


def log(event: str, **fields: Any) -> None:
    print(json.dumps({"event": event, **fields}), flush=True)


def signed(secret: str, headers: Any, body: bytes, now: float) -> bool:
    """Checks a Standard Webhooks signature."""
    message_id, sent, given = (
        headers.get(f"webhook-{k}", "") for k in ("id", "timestamp", "signature")
    )
    if not message_id or not sent.isdigit() or abs(now - int(sent)) > TOLERANCE_SECONDS:
        return False
    key = base64.b64decode(secret.removeprefix("whsec_"))
    mac = hmac.new(key, f"{message_id}.{sent}.".encode() + body, hashlib.sha256).digest()
    expected = "v1," + base64.b64encode(mac).decode()
    return any(hmac.compare_digest(expected, each) for each in given.split(" "))


class Freeze:
    """A deploy freeze that survives a restart."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def reason(self) -> str | None:
        return self.path.read_text().strip() if self.path.exists() else None

    def set(self, reason: str | None) -> None:
        if reason:
            self.path.write_text(reason)
        else:
            self.path.unlink(missing_ok=True)


class Deploys:
    """Runs one deploy of the newest main at a time. Goes back to the version before on failure."""

    def __init__(self, repo: Path, run: Any = subprocess.run, note: Any = None) -> None:
        self.repo, self._run, self._note = repo, run, note or post_note
        self.done: deque[dict[str, Any]] = deque(maxlen=50)
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._waiting: deque[dict[str, Any]] = deque()
        self._wake = threading.Condition()

    def ask(self, delivery: str, why: str, callback: tuple[str, str] | None) -> bool:
        with self._wake:
            if delivery in self._seen:
                return False
            self._seen[delivery] = None
            if len(self._seen) > 1000:
                self._seen.popitem(last=False)
            self._waiting.append({"why": why, "callback": callback})
            self._wake.notify()
            return True

    def work(self) -> None:
        while True:
            with self._wake:
                while not self._waiting:
                    self._wake.wait()
                asked = self._waiting.popleft()
            try:
                self.deploy(asked)
            except Exception as error:
                log("deploy.broke", error=str(error))

    def _git(self, *args: str) -> str:
        done = self._run(
            ["git", "-C", str(self.repo), *args], check=True, capture_output=True, text=True
        )
        return done.stdout.strip()

    def _start(self, version: str) -> None:
        self._run(
            ["docker", "compose", "up", "-d", "--build", "--wait", "--no-deps", *SERVICES],
            check=True, capture_output=True, text=True, timeout=900,
            cwd=self.repo / "deploy/production",
            env={**os.environ, "TIDEPOOL_VERSION": version[:12]},
        )  # fmt: skip

    def deploy(self, asked: dict[str, Any]) -> dict[str, Any]:
        began = time.time()
        before = self._git("rev-parse", "HEAD")
        self._git("fetch", "--quiet", "origin", "main")
        after = self._git("rev-parse", "origin/main")
        result: dict[str, Any] = {"why": asked["why"], "from": before[:12], "to": after[:12]}
        if before == after:
            result["state"] = "current"
        else:
            try:
                self._git("checkout", "--quiet", "--detach", after)
                self._start(after)
                result["state"] = "deployed"
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
                result["error"] = str(getattr(error, "stderr", "") or error)[-500:]
                self._git("checkout", "--quiet", "--detach", before)
                self._start(before)
                result["state"] = "rolled back"
        result["seconds"] = round(time.time() - began, 1)
        self.done.appendleft(result)
        log(
            "deploy." + result["state"].replace(" ", "_"),
            **{k: v for k, v in result.items() if k != "state"},
        )
        if asked["callback"]:
            self._note(asked["callback"], said(result))
        return result


def said(result: dict[str, Any]) -> str:
    if result["state"] == "deployed":
        return (
            f"Deployed `{result['to']}` to production in {result['seconds']} s. "
            "Every health check passes."
        )
    if result["state"] == "current":
        return f"Production already runs `{result['to']}`."
    return (
        f"The deploy of `{result['to']}` failed. Production runs `{result['from']}` again.\n\n"
        f"```\n{result['error']}\n```"
    )


def post_note(callback: tuple[str, str], body: str) -> None:
    url, token = callback
    reachable = os.environ.get("SPOTLIGHT_URL")
    if reachable:  # where Spotlight answers from here, if not at its own address
        url = reachable.rstrip("/") + urllib.parse.urlsplit(url).path
    request = urllib.request.Request(
        url + "/notes",
        data=json.dumps({"body": body}).encode(),
        headers={
            "content-type": "application/json",
            "authorization": f"Bearer {token}",
            "user-agent": "tidepool-deployer",  # proxies may refuse the default one
        },
    )
    try:
        urllib.request.urlopen(request, timeout=10).close()
    except OSError as error:
        log("note.failed", error=str(error))


def answer(
    freeze: Freeze, deploys: Deploys, headers: Any, asked: dict[str, Any]
) -> tuple[int, dict[str, Any]]:
    """What a signed request from a Spotlight hook gets."""
    if asked.get("on") == "pull-request.opening":
        reason = freeze.reason()
        return 200, {"deny": f"Production is frozen: {reason}"} if reason else {"ok": True}
    if asked.get("on") == "pull-request.merged":
        url, token = headers.get("spotlight-callback-url"), headers.get("spotlight-callback-token")
        why = str((asked.get("event") or {}).get("url") or "a merge")
        queued = deploys.ask(headers["webhook-id"], why, (url, token) if url and token else None)
        return 202, {"queued": queued}
    return 422, {"error": "This hook event is not one the deployer knows."}


def handler(
    secret: str, operator: str, freeze: Freeze, deploys: Deploys, clock_ahead: int = 0
) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: Any) -> None:
            pass

        def _send(self, status: int, payload: Any) -> None:
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            if self.path == "/healthz":
                self._send(200, {"status": "ok", "frozen": freeze.reason() is not None})
            elif self.path == "/deploys":
                self._send(200, list(deploys.done))
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self) -> None:
            size = int(self.headers.get("content-length") or 0)
            if size > MAX_BODY:
                return self._send(413, {"error": "too large"})
            raw = self.rfile.read(size)
            if self.path == "/hooks/spotlight":
                if not signed(secret, self.headers, raw, time.time() + clock_ahead):
                    log("hook.refused")
                    return self._send(401, {"error": "bad signature"})
                return self._send(*answer(freeze, deploys, self.headers, json.loads(raw)))
            if self.path == "/freeze":
                if not hmac.compare_digest(
                    self.headers.get("authorization", ""), f"Bearer {operator}"
                ):
                    return self._send(401, {"error": "not allowed"})
                freeze.set(json.loads(raw or b"{}").get("reason"))
                log("freeze.changed", frozen=freeze.reason() is not None)
                return self._send(200, {"frozen": freeze.reason()})
            return self._send(404, {"error": "not found"})

    return Handler


def main() -> None:
    freeze = Freeze(Path(os.environ.get("STATE_DIR", "/state")) / "freeze")
    deploys = Deploys(Path(os.environ["DEPLOY_DIR"]))
    threading.Thread(target=deploys.work, daemon=True).start()
    # Seconds the clock of Spotlight is ahead: 0, except for a dev stack with a shifted clock.
    clock_ahead = int(os.environ.get("SPOTLIGHT_CLOCK_AHEAD") or 0)
    serving = handler(
        os.environ["HOOK_SECRET"], os.environ["OPERATOR_TOKEN"], freeze, deploys, clock_ahead
    )
    log("startup", port=8090)
    ThreadingHTTPServer(("0.0.0.0", 8090), serving).serve_forever()


if __name__ == "__main__":
    main()
