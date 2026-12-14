from __future__ import annotations

import pytest

from ingest.mapping import (
    invalid_service_id,
    map_description,
    map_severity,
    map_title,
    resolve_service,
    unmapped_severity,
)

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
        ("sev1", "SEV1"),
        ("sev2", "SEV2"),
        ("sev3", "SEV3"),
        ("sev4", "SEV4"),
        ("p1", "SEV1"),
        ("p2", "SEV2"),
        ("p3", "SEV3"),
        ("p4", "SEV4"),
        ("SEV1", "SEV1"),
        (" P2 ", "SEV2"),
        ("p5", "SEV3"),
        ("sev5", "SEV3"),
        ("p0", "SEV3"),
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


def test_title_collapses_whitespace():
    assert map_title({}, {"summary": "disk\nfull\t on  db1"}, "f") == "disk full on db1"
    assert map_title({}, {"summary": "a\r\n\r\nb"}, "f") == "a b"
    assert map_title({"alertname": "good"}, {"summary": "\n\t "}, "f") == "good"
    assert map_title({"alertname": "Alert\nwith\nnewlines"}, {}, "f") == "Alert with newlines"
    assert map_title({}, {}, "fp\nwith\twhitespace") == "Alert fp with whitespace"


def test_title_long_input_with_whitespace_at_cut_point():
    text = "x" * 190 + " " + "y" * 100
    result = map_title({}, {"summary": text}, "f")
    assert len(result) == 200
    assert not result.endswith(" ")


@pytest.mark.parametrize("annotations", [{}, {"description": 5}, {"description": "  \n "}])
def test_description_missing_or_empty(annotations):
    assert map_description(annotations) is None


def test_description_trimmed_and_cut():
    assert map_description({"description": "  Disk is full\n"}) == "Disk is full"
    assert map_description({"description": "x" * 2500}) == "x" * 2000


def test_description_cut_counts_utf16_units():
    # The API counts UTF-16 code units; each emoji is two, and a pair is never split.
    out = map_description({"description": "a" + "\U0001f525" * 1500})
    assert out == "a" + "\U0001f525" * 999
    assert len(out.encode("utf-16-le")) // 2 == 1999


def test_unmapped_severity():
    assert unmapped_severity({"severity": "p5"}) == "p5"
    assert unmapped_severity({"severity": "P1"}) is None
    assert unmapped_severity({}) is None


def test_invalid_service_id():
    assert invalid_service_id({"tidepool_service_id": "abc"}) == "abc"
    assert invalid_service_id({"tidepool_service_id": "0"}) == "0"
    assert invalid_service_id({"tidepool_service_id": "-3"}) == "-3"
    assert invalid_service_id({"tidepool_service_id": "1.5"}) == "1.5"
    assert invalid_service_id({"tidepool_service_id": "7"}) is None
    assert invalid_service_id({"tidepool_service_id": ""}) is None
    assert invalid_service_id({"tidepool_service_id": "  "}) is None
    assert invalid_service_id({}) is None
