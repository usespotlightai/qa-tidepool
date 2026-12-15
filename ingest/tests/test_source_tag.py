from __future__ import annotations

import pytest
from conftest import alert, payload, post
from test_pagerduty import PATH as PD_PATH
from test_pagerduty import pd
from test_pagerduty import post as pd_post

AM = "/webhooks/alertmanager"
GF = "/webhooks/grafana"


def tag_logs(caplog):
    return [r for r in caplog.records if r.getMessage() == "incident.tag_failed"]


@pytest.mark.parametrize("path,src", [(AM, "alertmanager"), (GF, "grafana")])
def test_firing_sets_source_tag(ingest, fake, path, src):
    post(ingest, path, payload(alert()))
    assert fake.incidents[1]["tags"] == [f"source:{src}"]
    assert ("PUT", "/incidents/1/tags") in fake.requests


def test_pagerduty_sets_source_tag(make_ingest, fake):
    base = make_ingest(default_service_id=1, pagerduty_secret="s3cret")
    status, _ = pd_post(base, PD_PATH, pd())
    assert status == 200
    assert fake.incidents[1]["tags"] == ["source:pagerduty"]


def test_duplicate_firing_tags_once(ingest, fake):
    post(ingest, GF, payload(alert()))
    post(ingest, GF, payload(alert()))
    assert [r for r in fake.requests if r[0] == "PUT"] == [("PUT", "/incidents/1/tags")]


def test_ack_and_resolve_do_not_tag(ingest, fake):
    post(ingest, GF, payload(alert()))
    puts = len([r for r in fake.requests if r[0] == "PUT"])
    post(ingest, GF, payload(alert(status="resolved")))
    assert len([r for r in fake.requests if r[0] == "PUT"]) == puts


@pytest.mark.parametrize(
    "fail,status,retryable",
    [
        (400, 400, False),
        (404, 404, False),
        (500, 500, True),
        (429, 429, True),
        ("drop", None, True),
    ],
)
def test_tag_failure_is_best_effort(ingest, fake, store, caplog, fail, status, retryable):
    # create ok, then the tag call fails (the alert has no description, so no note call)
    fake.fail_next(None, fail)
    with caplog.at_level("INFO", logger="ingest"):
        code, body = post(ingest, GF, payload(alert()))
    assert code == 200 and body["processed"] == 1
    assert store.get("fp1") is not None
    recs = tag_logs(caplog)
    assert len(recs) == 1
    f = recs[0].fields
    assert f["op"] == "set_tags" and f["incident_id"] == 1 and f["fingerprint"]
    assert f["source"] == "grafana" and f["retryable"] is retryable
    assert f["status"] == status
    assert any(r.getMessage() == "incident.opened" for r in caplog.records)


def described() -> dict:
    a = alert()
    a["annotations"]["description"] = "Details"
    return a


def test_note_failure_still_tags(ingest, fake, caplog):
    fake.fail_next(None, 500)
    with caplog.at_level("INFO", logger="ingest"):
        post(ingest, GF, payload(described()))
    assert fake.incidents[1]["tags"] == ["source:grafana"]
    assert not tag_logs(caplog)


def test_tag_failure_still_adds_note(ingest, fake):
    fake.fail_next(None, None, 500)
    post(ingest, GF, payload(described()))
    assert fake.incidents[1]["timeline"][0]["body"] == "Details"
