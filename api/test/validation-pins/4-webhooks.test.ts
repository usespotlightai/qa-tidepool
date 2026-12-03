import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { seed, send } from './helpers.js';

// Pins the CURRENT validation responses (status + full body) of these routes.
// Recorded from main; do not "fix" an expectation here without a deliberate behaviour change.
// Seed: service 1, webhook 1, SEV1 incident 1 (resolved) with postmortem 1 (draft), action item 1,
// maintenance window 1 (scheduled). Clock is fixed at 2026-01-01T00:00:00.000Z.

let app: Hono;
beforeEach(async () => {
  app = await seed();
});

describe("POST /webhooks", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/webhooks", { raw: "" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received undefined"
        }
      ]
    });
  });
  it("malformed JSON", async () => {
    const res = await send(app, "POST", "/webhooks", { raw: "{" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received undefined"
        }
      ]
    });
  });
  it("empty object", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "url"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "event_types"
          ],
          "message": "Invalid input: expected array, received undefined"
        }
      ]
    });
  });
  it("missing event_types", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "event_types"
          ],
          "message": "Invalid input: expected array, received undefined"
        }
      ]
    });
  });
  it("url wrong type", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":5,"event_types":["incident.created"]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "url"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("url not http", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"ftp://x.test/h","event_types":["incident.created"]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "url"
          ],
          "message": "must be an http or https URL"
        }
      ]
    });
  });
  it("url 2001 chars", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://x.test/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","event_types":["incident.created"]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_big",
          "maximum": 2000,
          "inclusive": true,
          "path": [
            "url"
          ],
          "message": "Too big: expected string to have <=2000 characters"
        }
      ]
    });
  });
  it("empty event_types", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":[]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "array",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "event_types"
          ],
          "message": "Too small: expected array to have >=1 items"
        }
      ]
    });
  });
  it("unknown event type", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.deleted"]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "incident.created",
            "incident.acknowledged",
            "incident.resolved",
            "incident.reopened",
            "incident.escalated",
            "budget.alert",
            "maintenance.started"
          ],
          "path": [
            "event_types",
            0
          ],
          "message": "Invalid option: expected one of \"incident.created\"|\"incident.acknowledged\"|\"incident.resolved\"|\"incident.reopened\"|\"incident.escalated\"|\"budget.alert\"|\"maintenance.started\""
        }
      ]
    });
  });
  it("event_types wrong type", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":"incident.created"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "event_types"
          ],
          "message": "Invalid input: expected array, received string"
        }
      ]
    });
  });
  it("service_id 0", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"service_id":0} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 0,
          "inclusive": false,
          "path": [
            "service_id"
          ],
          "message": "Too small: expected number to be >0"
        }
      ]
    });
  });
  it("service_id wrong type", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"service_id":"1"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "number",
          "code": "invalid_type",
          "path": [
            "service_id"
          ],
          "message": "Invalid input: expected number, received string"
        }
      ]
    });
  });
  it("unknown service_id", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"service_id":999} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "service_id"
          ],
          "message": "service 999 not found"
        }
      ]
    });
  });
  it("description 201 chars", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"description":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_big",
          "maximum": 200,
          "inclusive": true,
          "path": [
            "description"
          ],
          "message": "Too big: expected string to have <=200 characters"
        }
      ]
    });
  });
  it("paused wrong type", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"paused":"no"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "boolean",
          "code": "invalid_type",
          "path": [
            "paused"
          ],
          "message": "Invalid input: expected boolean, received string"
        }
      ]
    });
  });
  it("secret too short", async () => {
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"secret":"short"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_small",
          "minimum": 16,
          "inclusive": true,
          "path": [
            "secret"
          ],
          "message": "Too small: expected string to have >=16 characters"
        }
      ]
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (201), not rejected.
    const res = await send(app, "POST", "/webhooks", { json: {"url":"http://localhost:9/h","event_types":["incident.created"],"bogus":1} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      "id": 2,
      "url": "http://localhost:9/h",
      "event_types": [
        "incident.created"
      ],
      "service_id": null,
      "paused": false,
      "description": "",
      "secret_set": true,
      "created_at": "2026-01-01T00:00:00.000Z",
      "updated_at": "2026-01-01T00:00:00.000Z",
      secret: expect.any(String)
    });
  });
});

describe("GET /webhooks", () => {
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/webhooks?service_id=abc");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "number",
          "code": "invalid_type",
          "received": "NaN",
          "path": [
            "service_id"
          ],
          "message": "Invalid input: expected number, received NaN"
        }
      ]
    });
  });
  it("service_id 0", async () => {
    const res = await send(app, "GET", "/webhooks?service_id=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 0,
          "inclusive": false,
          "path": [
            "service_id"
          ],
          "message": "Too small: expected number to be >0"
        }
      ]
    });
  });
  it("bad paused", async () => {
    const res = await send(app, "GET", "/webhooks?paused=yes");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "true",
            "false"
          ],
          "path": [
            "paused"
          ],
          "message": "Invalid option: expected one of \"true\"|\"false\""
        }
      ]
    });
  });
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/webhooks?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "url": "http://localhost:9/h",
        "event_types": [
          "incident.created"
        ],
        "service_id": null,
        "paused": false,
        "description": "",
        "secret_set": true,
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z"
      }
    ]);
  });
});

describe("GET /webhooks/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("PATCH /webhooks/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { raw: "" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received undefined"
        }
      ]
    });
  });
  it("malformed JSON", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { raw: "{" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received undefined"
        }
      ]
    });
  });
  it("empty object", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [],
          "message": "at least one field required"
        }
      ]
    });
  });
  it("url not http", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"url":"ftp://x.test"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "url"
          ],
          "message": "must be an http or https URL"
        }
      ]
    });
  });
  it("empty event_types", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"event_types":[]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "array",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "event_types"
          ],
          "message": "Too small: expected array to have >=1 items"
        }
      ]
    });
  });
  it("service_id 0", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"service_id":0} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 0,
          "inclusive": false,
          "path": [
            "service_id"
          ],
          "message": "Too small: expected number to be >0"
        }
      ]
    });
  });
  it("unknown service_id", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"service_id":999} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "service_id"
          ],
          "message": "service 999 not found"
        }
      ]
    });
  });
  it("paused wrong type", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"paused":"no"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "boolean",
          "code": "invalid_type",
          "path": [
            "paused"
          ],
          "message": "Invalid input: expected boolean, received string"
        }
      ]
    });
  });
  it("secret too short", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"secret":"short"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_small",
          "minimum": 16,
          "inclusive": true,
          "path": [
            "secret"
          ],
          "message": "Too small: expected string to have >=16 characters"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"bogus":1} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [],
          "message": "at least one field required"
        }
      ]
    });
  });
  it("extra field alongside valid", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "PATCH", "/webhooks/1", { json: {"description":"x","bogus":1} });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "id": 1,
      "url": "http://localhost:9/h",
      "event_types": [
        "incident.created"
      ],
      "service_id": null,
      "paused": false,
      "description": "x",
      "secret_set": true,
      "created_at": "2026-01-01T00:00:00.000Z",
      "updated_at": "2026-01-01T00:00:00.000Z"
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "PATCH", "/webhooks/999", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [],
          "message": "at least one field required"
        }
      ]
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/webhooks/abc", { json: {"description":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/webhooks/0", { json: {"description":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/webhooks/-1", { json: {"description":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/webhooks/1.5", { json: {"description":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("DELETE /webhooks/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/webhooks/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/webhooks/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/webhooks/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/webhooks/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("POST /webhooks/:id/pause", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/abc/pause");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/0/pause");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/-1/pause");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1.5/pause");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("POST /webhooks/:id/resume", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/abc/resume");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/0/resume");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/-1/resume");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1.5/resume");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("POST /webhooks/:id/ping", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/abc/ping");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/0/ping");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/-1/ping");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1.5/ping");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
});

describe("GET /webhooks/:id/deliveries", () => {
  it("bad status", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?status=done");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "pending",
            "succeeded",
            "failed"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"pending\"|\"succeeded\"|\"failed\""
        }
      ]
    });
  });
  it("bad event_type", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?event_type=nope");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "incident.created",
            "incident.acknowledged",
            "incident.resolved",
            "incident.reopened",
            "incident.escalated",
            "budget.alert",
            "maintenance.started",
            "webhook.ping"
          ],
          "path": [
            "event_type"
          ],
          "message": "Invalid option: expected one of \"incident.created\"|\"incident.acknowledged\"|\"incident.resolved\"|\"incident.reopened\"|\"incident.escalated\"|\"budget.alert\"|\"maintenance.started\"|\"webhook.ping\""
        }
      ]
    });
  });
  it("limit 0", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?limit=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "limit"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
  it("limit 201", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?limit=201");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_big",
          "maximum": 200,
          "inclusive": true,
          "path": [
            "limit"
          ],
          "message": "Too big: expected number to be <=200"
        }
      ]
    });
  });
  it("limit abc", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?limit=abc");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "number",
          "code": "invalid_type",
          "received": "NaN",
          "path": [
            "limit"
          ],
          "message": "Invalid input: expected number, received NaN"
        }
      ]
    });
  });
  it("limit 1.5", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?limit=1.5");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "int",
          "format": "safeint",
          "code": "invalid_type",
          "path": [
            "limit"
          ],
          "message": "Invalid input: expected int, received number"
        }
      ]
    });
  });
  it("before 0", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?before=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 0,
          "inclusive": false,
          "path": [
            "before"
          ],
          "message": "Too small: expected number to be >0"
        }
      ]
    });
  });
  it("before abc", async () => {
    const res = await send(app, "GET", "/webhooks/1/deliveries?before=abc");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "number",
          "code": "invalid_type",
          "received": "NaN",
          "path": [
            "before"
          ],
          "message": "Invalid input: expected number, received NaN"
        }
      ]
    });
  });
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/webhooks/1/deliveries?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "event_id": 1,
        "subscription_id": 1,
        "status": "pending",
        "attempt_count": 0,
        "next_attempt_at": "2026-01-01T00:00:00.000Z",
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
        "event": {
          "id": 1,
          "type": "incident.created",
          "created_at": "2026-01-01T00:00:00.000Z"
        },
        "attempts": []
      }
    ]);
  });
  it("unknown id with bad query", async () => {
    const res = await send(app, "GET", "/webhooks/999/deliveries?limit=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "limit"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/abc/deliveries");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/0/deliveries");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/-1/deliveries");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1.5/deliveries");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
  it("bad id with bad query", async () => {
    const res = await send(app, "GET", "/webhooks/abc/deliveries?limit=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "limit"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
});

describe("GET /webhooks/:id/deliveries/:deliveryId", () => {
  it("webhook id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/abc/deliveries/1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("webhook id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/0/deliveries/1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("webhook id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/-1/deliveries/1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("webhook id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1.5/deliveries/1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
  it("delivery id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1/deliveries/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery abc not found"
    });
  });
  it("delivery id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1/deliveries/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery 0 not found"
    });
  });
  it("delivery id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1/deliveries/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery -1 not found"
    });
  });
  it("delivery id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/webhooks/1/deliveries/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery 1.5 not found"
    });
  });
});

describe("POST /webhooks/:id/deliveries/:deliveryId/redeliver", () => {
  it("webhook id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/abc/deliveries/1/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook abc not found"
    });
  });
  it("webhook id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/0/deliveries/1/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 0 not found"
    });
  });
  it("webhook id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/-1/deliveries/1/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook -1 not found"
    });
  });
  it("webhook id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1.5/deliveries/1/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "webhook 1.5 not found"
    });
  });
  it("delivery id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1/deliveries/abc/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery abc not found"
    });
  });
  it("delivery id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1/deliveries/0/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery 0 not found"
    });
  });
  it("delivery id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1/deliveries/-1/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery -1 not found"
    });
  });
  it("delivery id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/webhooks/1/deliveries/1.5/redeliver");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "delivery 1.5 not found"
    });
  });
});

