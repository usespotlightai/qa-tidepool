from __future__ import annotations

import pytest
from conftest import alert, payload, post

from ingest.config import Config, ConfigError
from ingest.mapping import map_severity

AM = "/webhooks/alertmanager"


def _cfg(value):
    return Config.from_env({"TIDEPOOL_API_URL": "http://x", "INGEST_DEFAULT_SEVERITY": value})


def test_default_is_sev3():
    assert Config.from_env({"TIDEPOOL_API_URL": "http://x"}).default_severity == "SEV3"


@pytest.mark.parametrize("raw", ["", "   "])
def test_blank_is_sev3(raw):
    assert _cfg(raw).default_severity == "SEV3"


@pytest.mark.parametrize(
    "raw,want", [("sev1", "SEV1"), ("SEV2", "SEV2"), (" Sev4 ", "SEV4"), ("sev3", "SEV3")]
)
def test_valid_values(raw, want):
    assert _cfg(raw).default_severity == want


@pytest.mark.parametrize("raw", ["SEV5", "SEV0", "critical", "3", "P1"])
def test_invalid_values(raw):
    with pytest.raises(ConfigError, match="INGEST_DEFAULT_SEVERITY"):
        _cfg(raw)


def test_map_severity_default_argument():
    assert map_severity({}) == "SEV3"
    assert map_severity({"severity": "weird"}, "SEV2") == "SEV2"
    assert map_severity({}, "SEV2") == "SEV2"
    assert map_severity({"severity": 5}, "SEV2") == "SEV2"
    assert map_severity({"severity": "sev1"}, "SEV2") == "SEV1"


def test_unmapped_and_missing_labels_use_configured_default(make_ingest, fake):
    base = make_ingest(default_severity="SEV2")
    no_label = alert("a1")
    del no_label["labels"]["severity"]
    post(base, AM, payload(no_label))
    post(base, AM, payload(alert("a2", severity="p5")))
    post(base, AM, payload(alert("a3", severity="critical")))
    assert [fake.incidents[i]["severity"] for i in (1, 2, 3)] == ["SEV2", "SEV2", "SEV1"]
