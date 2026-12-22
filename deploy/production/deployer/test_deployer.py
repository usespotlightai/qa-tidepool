import base64
import hashlib
import hmac
import json
import subprocess
from types import SimpleNamespace

import pytest
from deployer import Deploys, Freeze, answer, said, signed

KEY = b"0123456789abcdef01234567"
SECRET = "whsec_" + base64.b64encode(KEY).decode()


def headers(body: bytes, sent: int = 1000, key: bytes = KEY) -> dict[str, str]:
    mac = hmac.new(key, f"msg_1.{sent}.".encode() + body, hashlib.sha256).digest()
    return {
        "webhook-id": "msg_1",
        "webhook-timestamp": str(sent),
        "webhook-signature": "v1," + base64.b64encode(mac).decode(),
    }


def test_takes_only_a_fresh_request_signed_with_the_secret():
    assert signed(SECRET, headers(b"{}"), b"{}", 1001)
    assert not signed(SECRET, headers(b"{}"), b"[]", 1001)
    assert not signed(SECRET, headers(b"{}", key=b"x" * 24), b"{}", 1001)
    assert not signed(SECRET, headers(b"{}"), b"{}", 1000 + 301)
    assert not signed(SECRET, {}, b"{}", 1001)


class Repo:
    """Git and Docker as the deployer calls them: main is at `after`, and `broken` versions do not start."""

    def __init__(self, before="a" * 40, after="b" * 40, broken=()):
        self.head, self.after, self.broken, self.started = before, after, broken, []

    def __call__(self, command, **options):
        out = ""
        if command[0] == "docker":
            version = options["env"]["TIDEPOOL_VERSION"]
            self.started.append(version)
            if version in self.broken:
                raise subprocess.CalledProcessError(1, command, stderr="api is unhealthy")
        elif command[3] == "rev-parse":
            out = self.head if command[4] == "HEAD" else self.after
        elif command[3] == "checkout":
            self.head = command[-1]
        return SimpleNamespace(stdout=out)


@pytest.fixture
def notes():
    return []


def deploys(repo, notes, tmp_path):
    return Deploys(tmp_path, run=repo, note=lambda _callback, body: notes.append(body))


ASKED = {"why": "https://github.com/x/y/pull/1", "callback": ("url", "token")}


def test_deploys_main_and_says_so_on_the_task(notes, tmp_path):
    repo = Repo()
    result = deploys(repo, notes, tmp_path).deploy(ASKED)
    assert (result["state"], repo.started, repo.head) == ("deployed", ["b" * 12], "b" * 40)
    assert notes[0].startswith("Deployed `bbbbbbbbbbbb`")


def test_goes_back_to_the_version_before_when_the_new_one_does_not_start(notes, tmp_path):
    repo = Repo(broken=("b" * 12,))
    result = deploys(repo, notes, tmp_path).deploy(ASKED)
    assert (result["state"], repo.started, repo.head) == (
        "rolled back",
        ["b" * 12, "a" * 12],
        "a" * 40,
    )
    assert "api is unhealthy" in notes[0]


def test_starts_nothing_when_production_is_current(notes, tmp_path):
    repo = Repo(after="a" * 40)
    assert deploys(repo, notes, tmp_path).deploy(ASKED)["state"] == "current"
    assert repo.started == []


def test_denies_a_pull_request_only_during_a_freeze(tmp_path):
    freeze, asked = Freeze(tmp_path / "freeze"), {"on": "pull-request.opening"}
    assert answer(freeze, None, {}, asked) == (200, {"ok": True})
    freeze.set("holidays")
    assert answer(freeze, None, {}, asked) == (200, {"deny": "Production is frozen: holidays"})
    freeze.set(None)
    assert answer(freeze, None, {}, asked) == (200, {"ok": True})


def test_queues_a_redelivered_merge_once(notes, tmp_path):
    queue, asked = (
        deploys(Repo(), notes, tmp_path),
        json.loads('{"on":"pull-request.merged","event":{"url":"u"}}'),
    )
    given = {"webhook-id": "msg_1"}
    assert answer(None, queue, given, asked) == (202, {"queued": True})
    assert answer(None, queue, given, asked) == (202, {"queued": False})


def test_refuses_an_event_it_does_not_know():
    assert answer(None, None, {}, {"on": "task.opened"})[0] == 422


def test_says_when_production_was_current():
    assert said({"state": "current", "to": "abc"}) == "Production already runs `abc`."
