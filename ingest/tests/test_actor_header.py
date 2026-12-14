from __future__ import annotations

from conftest import alert, payload, post


def test_acknowledge_sends_actor_header(make_ingest, fake):
    base = make_ingest()
    alert_payload = payload(alert(fp="fp1", tidepool_service_id="", service="API"))
    post(base, "/webhooks/alertmanager", alert_payload)
    alert_payload = payload(alert(fp="fp1", status="acknowledged"))
    post(base, "/webhooks/alertmanager", alert_payload)
    # Pair each request with its actor header
    pairs = zip(fake.requests, fake.users, strict=True)
    # Filter to only acknowledge requests
    ack_pairs = [(r, u) for r, u in pairs if r[1] == "/incidents/1/acknowledge"]
    assert len(ack_pairs) == 1
    assert ack_pairs[0][1] == "ingest"


def test_resolve_sends_actor_header(make_ingest, fake):
    base = make_ingest()
    alert_payload = payload(alert(fp="fp2", tidepool_service_id="", service="API"))
    post(base, "/webhooks/alertmanager", alert_payload)
    alert_payload = payload(alert(fp="fp2", status="resolved"))
    post(base, "/webhooks/alertmanager", alert_payload)
    # Pair each request with its actor header
    pairs = zip(fake.requests, fake.users, strict=True)
    # Filter to only resolve requests
    resolve_pairs = [(r, u) for r, u in pairs if r[1] == "/incidents/1/resolve"]
    assert len(resolve_pairs) == 1
    assert resolve_pairs[0][1] == "ingest"


def test_auto_ack_then_resolve_sends_actor_header(make_ingest, fake):
    base = make_ingest()
    alert_payload = payload(alert(fp="fp3", tidepool_service_id="", service="API"))
    post(base, "/webhooks/alertmanager", alert_payload)
    alert_payload = payload(alert(fp="fp3", status="resolved"))
    post(base, "/webhooks/alertmanager", alert_payload)
    # Pair each request with its actor header
    pairs = zip(fake.requests, fake.users, strict=True)
    # Filter to acknowledge and resolve requests (auto-ack happens on resolved status)
    ack_resolve_pairs = [(r, u) for r, u in pairs if "/acknowledge" in r[1] or "/resolve" in r[1]]
    # Should have both acknowledge and resolve
    assert len(ack_resolve_pairs) == 2
    assert all(u == "ingest" for _, u in ack_resolve_pairs)


def test_create_note_does_not_send_actor_header(make_ingest, fake):
    base = make_ingest()
    # Create incident with a description to trigger note creation
    post(base, "/webhooks/alertmanager", payload(alert(fp="fp4", tidepool_service_id="1")))
    # Pair each request with its actor header
    pairs = zip(fake.requests, fake.users, strict=True)
    # Filter to timeline (note) requests
    note_pairs = [(r, u) for r, u in pairs if "timeline" in r[1]]
    # If a note was created, it should not have the actor header
    if note_pairs:
        for _, user in note_pairs:
            assert user is None


def test_create_incident_does_not_send_actor_header(make_ingest, fake):
    base = make_ingest()
    alert_payload = payload(alert(fp="fp5", tidepool_service_id="", service="API"))
    post(base, "/webhooks/alertmanager", alert_payload)
    # Pair each request with its actor header
    pairs = zip(fake.requests, fake.users, strict=True)
    # Filter to incident create requests
    create_pairs = [(r, u) for r, u in pairs if r == ("POST", "/incidents")]
    # Create incidents should not have the actor header
    assert len(create_pairs) >= 1
    for _, user in create_pairs:
        assert user is None
