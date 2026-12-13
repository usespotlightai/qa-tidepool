from __future__ import annotations

import tomllib
from pathlib import Path

from conftest import alert, payload, post

import ingest
from ingest.pagerduty_sync import PagerDutyClient, sync_once
from ingest.tidepool import TidepoolClient

UA = f"tidepool-ingest/{ingest.__version__}"


def test_user_agent_uses_package_version():
    assert ingest.USER_AGENT == UA


def test_version_matches_package_metadata():
    pyproject = tomllib.loads((Path(__file__).parents[1] / "pyproject.toml").read_text())
    assert pyproject["project"]["dynamic"] == ["version"]
    assert pyproject["tool"]["setuptools"]["dynamic"]["version"] == {"attr": "ingest.__version__"}


def test_tidepool_calls_send_user_agent(make_ingest, fake):
    base = make_ingest()
    post(base, "/webhooks/alertmanager", payload(alert(tidepool_service_id="", service="API")))
    post(base, "/webhooks/alertmanager", payload(alert(status="resolved")))
    # Pair each request with its User-Agent; ingest never calls "/", so a stray
    # GET / from outside the test (a local port scanner) is left out.
    pairs = zip(fake.requests, fake.user_agents, strict=True)
    sent = [ua for (_, path), ua in pairs if path != "/"]
    paths = [r for r in fake.requests if r[1] != "/"]
    assert ("GET", "/services") in paths
    assert ("POST", "/incidents/1/resolve") in paths
    assert sent == [UA] * len(paths)


def test_pagerduty_calls_send_user_agent(fake, fake_pd):
    fake_pd.page_size = 1
    fake_pd.services = [{"name": "Billing", "teams": []}, {"name": "Search", "teams": []}]
    sync_once(PagerDutyClient(fake_pd.url, "t", timeout=2), TidepoolClient(fake.url, timeout=2))
    assert fake_pd.user_agents.count(UA) == 2
    assert not any(ua and "Python-urllib" in ua for ua in fake_pd.user_agents)
    assert UA in fake.user_agents
    assert not any(ua and "Python-urllib" in ua for ua in fake.user_agents)
