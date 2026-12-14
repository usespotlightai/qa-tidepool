from __future__ import annotations

import logging

import pytest

from ingest.config import Config
from ingest.logging_ import LOGGER, setup_logging


@pytest.fixture(autouse=True)
def reset_logger_level():
    yield
    setup_logging(logging.INFO)


def test_log_level_default():
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x"})
    assert c.log_level == logging.INFO


def test_log_level_unset():
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": ""})
    assert c.log_level == logging.INFO


def test_log_level_whitespace():
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": "  "})
    assert c.log_level == logging.INFO


@pytest.mark.parametrize(
    "value,expected",
    [
        ("debug", logging.DEBUG),
        ("DEBUG", logging.DEBUG),
        ("info", logging.INFO),
        ("INFO", logging.INFO),
        ("warning", logging.WARNING),
        ("WARNING", logging.WARNING),
        (" WARNING ", logging.WARNING),
        ("error", logging.ERROR),
        ("ERROR", logging.ERROR),
    ],
)
def test_log_level_values(value, expected):
    c = Config.from_env({"TIDEPOOL_API_URL": "http://x", "INGEST_LOG_LEVEL": value})
    assert c.log_level == expected


def test_setup_logging_sets_level():
    setup_logging(logging.WARNING)
    assert LOGGER.level == logging.WARNING
    setup_logging(logging.DEBUG)
    assert LOGGER.level == logging.DEBUG
    setup_logging(logging.INFO)
    assert LOGGER.level == logging.INFO


def test_setup_logging_filters_by_level():
    setup_logging(logging.WARNING)
    assert not LOGGER.isEnabledFor(logging.INFO)
    assert LOGGER.isEnabledFor(logging.WARNING)
    assert LOGGER.isEnabledFor(logging.ERROR)
    setup_logging(logging.DEBUG)
    assert LOGGER.isEnabledFor(logging.DEBUG)
    assert LOGGER.isEnabledFor(logging.INFO)
