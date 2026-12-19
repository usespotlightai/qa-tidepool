import hashlib
import hmac

import pytest

from ingest.signature import verify_pagerduty

SECRET = "s3cret"
RAW = b'{"event": {"id": "E1"}}'


def sig(secret=SECRET, raw=RAW):
    return hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()


@pytest.mark.parametrize("header", [None, ""])
def test_missing_header(header):
    assert verify_pagerduty(SECRET, RAW, header) is False


def test_single_v1_value():
    assert verify_pagerduty(SECRET, RAW, "v1=" + sig()) is True


@pytest.mark.parametrize(
    "header",
    [
        "v1=" + "0" * 64 + ",v1=SIG",
        "v1=SIG,v1=" + "0" * 64,
        "v1=" + "0" * 64 + ", v1=SIG , v1=" + "1" * 64,
    ],
)
def test_several_v1_values_any_match(header):
    assert verify_pagerduty(SECRET, RAW, header.replace("SIG", sig())) is True


def test_several_v1_values_none_match():
    header = "v1=" + "0" * 64 + ",v1=" + "1" * 64
    assert verify_pagerduty(SECRET, RAW, header) is False


def test_upper_case_hex():
    assert verify_pagerduty(SECRET, RAW, "v1=" + sig().upper()) is True


def test_v0_value_only():
    assert verify_pagerduty(SECRET, RAW, "v0=" + sig()) is False


def test_v0_ignored_next_to_valid_v1():
    assert verify_pagerduty(SECRET, RAW, "v0=bad,v1=" + sig()) is True


def test_wrong_secret():
    assert verify_pagerduty("other", RAW, "v1=" + sig()) is False


@pytest.mark.parametrize("raw", [RAW + b" ", b'{"event": {"id": "E2"}}'])
def test_body_changed_after_signing(raw):
    header = "v1=" + sig()
    assert verify_pagerduty(SECRET, raw, header) is False
