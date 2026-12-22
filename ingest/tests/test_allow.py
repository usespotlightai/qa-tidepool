import json
import urllib.error
import urllib.request

import pytest

WEBHOOKS = ["/webhooks/alertmanager", "/webhooks/grafana", "/webhooks/pagerduty"]


def call(base, method, path):
    data = None if method == "GET" else b"{}"
    req = urllib.request.Request(base + path, method=method, data=data)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.headers


@pytest.mark.parametrize("path", WEBHOOKS)
@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE", "PATCH"])
def test_webhook_405_allows_post(ingest, method, path):
    code, headers = call(ingest, method, path)
    assert (code, headers["Allow"]) == (405, "POST")


@pytest.mark.parametrize("path", ["/healthz", "/metrics"])
@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH"])
def test_get_only_paths_allow_get(ingest, method, path):
    code, headers = call(ingest, method, path)
    assert (code, headers["Allow"]) == (405, "GET, HEAD")


@pytest.mark.parametrize("method", ["PUT", "DELETE", "PATCH"])
def test_unknown_path_405_has_empty_allow(ingest, method):
    code, headers = call(ingest, method, "/nope")
    assert code == 405
    assert headers["Allow"] == ""


def test_other_responses_have_no_allow(ingest):
    for method, path in [("GET", "/healthz"), ("GET", "/metrics"), ("GET", "/nope")]:
        _, headers = call(ingest, method, path)
        assert "Allow" not in headers


@pytest.mark.parametrize("path", WEBHOOKS)
@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE", "PATCH"])
def test_webhook_with_query_405_allows_post(ingest, method, path):
    code, headers = call(ingest, method, path + "?team=pay")
    assert (code, headers["Allow"]) == (405, "POST")


@pytest.mark.parametrize("path", ["/healthz", "/metrics"])
@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH"])
def test_get_only_paths_with_query_allow_get(ingest, method, path):
    code, headers = call(ingest, method, path + "?x=1")
    assert (code, headers["Allow"]) == (405, "GET, HEAD")


@pytest.mark.parametrize("method", ["PUT", "DELETE", "PATCH"])
def test_unknown_path_with_query_405_has_empty_allow(ingest, method):
    code, headers = call(ingest, method, "/nope?x=1")
    assert code == 405
    assert headers["Allow"] == ""


def body_of(base, method, path):
    data = None if method == "GET" else b"{}"
    req = urllib.request.Request(base + path, method=method, data=data)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


@pytest.mark.parametrize("suffix", ["", "?x=1"])
@pytest.mark.parametrize("path", ["/healthz", "/metrics"])
@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH"])
def test_get_only_paths_405_body_says_method_not_allowed(ingest, method, path, suffix):
    code, body = body_of(ingest, method, path + suffix)
    assert (code, body) == (405, {"error": "method not allowed"})


@pytest.mark.parametrize("path", ["/healthz", "/metrics", "/healthz?x=1"])
def test_head_matches_get_without_body(ingest, path):
    get = urllib.request.urlopen(urllib.request.Request(ingest + path), timeout=5)
    get_body = get.read()
    head = urllib.request.urlopen(urllib.request.Request(ingest + path, method="HEAD"), timeout=5)
    assert head.status == get.status
    assert head.read() == b""
    assert head.headers["Content-Type"] == get.headers["Content-Type"]
    assert head.headers["Cache-Control"] == get.headers["Cache-Control"] == "no-store"
    assert int(head.headers["Content-Length"]) == len(get_body)


def test_head_unknown_path_is_404_without_body(ingest):
    code, headers = call(ingest, "HEAD", "/nope")
    assert code == 404
