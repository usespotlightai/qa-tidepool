from __future__ import annotations

import pytest

from ingest.mapping import map_severity, map_title, resolve_service

SERVICES = [{"id": 5, "name": "Payments"}]


@pytest.mark.parametrize(
    ("sev", "expected"),
    [
        ("critical", "SEV1"),
        ("ERROR", "SEV2"),
        ("high", "SEV2"),
        (" warning ", "SEV3"),
        ("info", "SEV4"),
        ("low", "SEV4"),
        ("weird", "SEV3"),
        (None, "SEV3"),
    ],
)
def test_severity(sev, expected):
    labels = {} if sev is None else {"severity": sev}
    assert map_severity(labels) == expected


def test_service_order():
    assert resolve_service({"tidepool_service_id": "7", "service": "payments"}, SERVICES, 1) == 7
    assert resolve_service({"tidepool_service_id": "abc", "service": "PAYMENTS"}, SERVICES, 1) == 5
    assert resolve_service({"tidepool_service_id": "0"}, SERVICES, 1) == 1
    assert resolve_service({"service": "unknown"}, SERVICES, None) is None


def test_title_fallbacks():
    assert map_title({"alertname": "A"}, {"summary": "  S  "}, "f") == "S"
    assert map_title({"alertname": " A "}, {"summary": "   "}, "f") == "A"
    assert map_title({}, {}, "f") == "Alert f"
    assert len(map_title({}, {"summary": "x" * 500}, "f")) == 200
