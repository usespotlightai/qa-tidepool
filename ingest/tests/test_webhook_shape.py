from __future__ import annotations

import pytest
from conftest import post

OLD_MESSAGE = {"error": "body must be an object with an alerts array"}


@pytest.mark.parametrize("source", ["alertmanager", "grafana"])
@pytest.mark.parametrize(
    ("body", "index"),
    [
        ({"alerts": [{}, 1, "x"]}, 1),
        ({"alerts": [None]}, 0),
        ({"alerts": [[]]}, 0),
    ],
)
def test_non_object_alert_names_first_bad_index(ingest, source, body, index):
    status, resp = post(ingest, f"/webhooks/{source}", body)
    assert status == 400
    assert resp == {"error": f"alerts[{index}] must be an object"}


@pytest.mark.parametrize("source", ["alertmanager", "grafana"])
@pytest.mark.parametrize("body", [{}, {"alerts": "x"}, [], {"alerts": {}}])
def test_other_bad_shapes_keep_old_message(ingest, source, body):
    status, resp = post(ingest, f"/webhooks/{source}", body)
    assert status == 400
    assert resp == OLD_MESSAGE


@pytest.mark.parametrize("source", ["alertmanager", "grafana"])
def test_empty_alerts_still_ok(ingest, source):
    status, _ = post(ingest, f"/webhooks/{source}", {"alerts": []})
    assert status == 200
