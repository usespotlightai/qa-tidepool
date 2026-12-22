from __future__ import annotations

import pytest
from conftest import alert, payload, post

from ingest.tidepool import Retryable, TidepoolClient

AM = "/webhooks/alertmanager"
MALFORMED = [b"not json", b'{"id":', b"<html>"]
NOT_OBJECT_SERVICE = [b"[1]", b'"x"']
NO_ID_INCIDENT = [b"[]", b'{"no":"id"}', b'{"id":"7"}', b'{"id":null}', b"true"]


@pytest.fixture
def client(fake):
    return TidepoolClient(fake.url, timeout=2)


def _calls(client):
    return {
        "list_services": lambda: client.list_services(),
        "create_service": lambda: client.create_service("X", "team"),
        "create_incident": lambda: client.create_incident(1, "t", "SEV1"),
    }


@pytest.mark.parametrize("raw", MALFORMED)
@pytest.mark.parametrize("op", ["list_services", "create_service", "create_incident"])
def test_malformed_json_is_retryable(fake, client, op, raw):
    fake.fail_next(("body", raw))
    with pytest.raises(Retryable) as exc:
        _calls(client)[op]()
    assert exc.value.status is None
    assert exc.value.detail == "invalid JSON from API"


def test_malformed_services_response_is_not_cached(fake, client):
    fake.fail_next(("body", b"not json"))
    with pytest.raises(Retryable):
        client.list_services()
    assert [s["name"] for s in client.list_services()] == ["API", "Checkout"]


@pytest.mark.parametrize("raw", NOT_OBJECT_SERVICE)
def test_create_service_non_object_is_retryable(fake, client, raw):
    fake.fail_next(("body", raw))
    with pytest.raises(Retryable) as exc:
        client.create_service("X", "team")
    assert exc.value.status is None
    assert exc.value.detail == "response was not an object"


@pytest.mark.parametrize("raw", NO_ID_INCIDENT)
def test_create_incident_without_id_is_retryable(fake, client, raw):
    fake.fail_next(("body", raw))
    with pytest.raises(Retryable) as exc:
        client.create_incident(1, "t", "SEV1")
    assert exc.value.status is None
    assert exc.value.detail == "response had no incident id"


@pytest.mark.parametrize("raw", [*MALFORMED, b'{"no":"id"}'])
def test_bad_body_returns_502_and_records_nothing(ingest, fake, store, raw):
    fake.fail_next(("body", raw))
    code, _ = post(ingest, AM, payload(alert()))
    assert code == 502
    assert store.count() == 0
    assert fake.incidents == {}
    assert post(ingest, AM, payload(alert()))[0] == 200
