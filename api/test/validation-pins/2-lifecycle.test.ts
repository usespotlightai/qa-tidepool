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

describe("POST /services/:id/maintenance", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { raw: "" });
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
    const res = await send(app, "POST", "/services/1/maintenance", { raw: "{" });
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
    const res = await send(app, "POST", "/services/1/maintenance", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "starts_at"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "ends_at"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("missing ends_at", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "ends_at"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("title wrong type", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":5,"starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("title 201 chars", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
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
            "title"
          ],
          "message": "Too big: expected string to have <=200 characters"
        }
      ]
    });
  });
  it("description 2001 chars", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z","description":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"} });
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
            "description"
          ],
          "message": "Too big: expected string to have <=2000 characters"
        }
      ]
    });
  });
  it("starts_at not a datetime", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"tomorrow","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$/",
          "path": [
            "starts_at"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("starts_at with offset", async () => {
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00+01:00","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$/",
          "path": [
            "starts_at"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("ends_at before starts_at", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-01-31T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "ends_at"
          ],
          "message": "ends_at must be after starts_at"
        }
      ]
    });
  });
  it("window longer than 30 days", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-03-15T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "ends_at"
          ],
          "message": "window may not be longer than 30 days"
        }
      ]
    });
  });
  it("starts_at in the past", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2025-12-01T00:00:00.000Z","ends_at":"2025-12-01T01:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "starts_at"
          ],
          "message": "starts_at must not be in the past"
        }
      ]
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (201), not rejected.
    const res = await send(app, "POST", "/services/1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z","bogus":1} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      "id": 2,
      "service_id": 1,
      "title": "t",
      "description": "",
      "starts_at": "2026-02-01T00:00:00.000Z",
      "ends_at": "2026-02-01T01:00:00.000Z",
      "canceled_at": null,
      "created_at": "2026-01-01T00:00:00.000Z",
      "updated_at": "2026-01-01T00:00:00.000Z",
      "state": "scheduled"
    });
  });
  it("unknown service with invalid body", async () => {
    const res = await send(app, "POST", "/services/999/maintenance", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "starts_at"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "ends_at"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/services/abc/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/services/0/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/services/-1/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/services/1.5/maintenance", { json: {"title":"t","starts_at":"2026-02-01T00:00:00.000Z","ends_at":"2026-02-01T01:00:00.000Z"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("GET /services/:id/maintenance", () => {
  it("bad state", async () => {
    const res = await send(app, "GET", "/services/1/maintenance?state=open");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "scheduled",
            "active",
            "completed",
            "canceled"
          ],
          "path": [
            "state"
          ],
          "message": "Invalid option: expected one of \"scheduled\"|\"active\"|\"completed\"|\"canceled\""
        }
      ]
    });
  });
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/services/1/maintenance?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "service_id": 1,
        "title": "m",
        "description": "",
        "starts_at": "2026-01-02T00:00:00.000Z",
        "ends_at": "2026-01-02T01:00:00.000Z",
        "canceled_at": null,
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
        "state": "scheduled"
      }
    ]);
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc/maintenance");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0/maintenance");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1/maintenance");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5/maintenance");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
  it("bad id with bad state", async () => {
    const res = await send(app, "GET", "/services/abc/maintenance?state=open");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "scheduled",
            "active",
            "completed",
            "canceled"
          ],
          "path": [
            "state"
          ],
          "message": "Invalid option: expected one of \"scheduled\"|\"active\"|\"completed\"|\"canceled\""
        }
      ]
    });
  });
});

describe("GET /maintenance", () => {
  it("bad state", async () => {
    const res = await send(app, "GET", "/maintenance?state=open");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "scheduled",
            "active",
            "completed",
            "canceled"
          ],
          "path": [
            "state"
          ],
          "message": "Invalid option: expected one of \"scheduled\"|\"active\"|\"completed\"|\"canceled\""
        }
      ]
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/maintenance?service_id=abc");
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
    const res = await send(app, "GET", "/maintenance?service_id=0");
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
  it("service_id 1.5", async () => {
    const res = await send(app, "GET", "/maintenance?service_id=1.5");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "int",
          "format": "safeint",
          "code": "invalid_type",
          "path": [
            "service_id"
          ],
          "message": "Invalid input: expected int, received number"
        }
      ]
    });
  });
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/maintenance?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "service_id": 1,
        "title": "m",
        "description": "",
        "starts_at": "2026-01-02T00:00:00.000Z",
        "ends_at": "2026-01-02T01:00:00.000Z",
        "canceled_at": null,
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
        "state": "scheduled"
      }
    ]);
  });
});

describe("GET /maintenance/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/maintenance/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/maintenance/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/maintenance/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/maintenance/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 1.5 not found"
    });
  });
});

describe("PATCH /maintenance/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/maintenance/1", { raw: "" });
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
    const res = await send(app, "PATCH", "/maintenance/1", { raw: "{" });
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
    const res = await send(app, "PATCH", "/maintenance/1", { json: {} });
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
  it("title wrong type", async () => {
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"title":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("starts_at not a datetime", async () => {
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"starts_at":"x"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$/",
          "path": [
            "starts_at"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("ends_at before starts_at", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"ends_at":"2026-01-01T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "ends_at"
          ],
          "message": "ends_at must be after starts_at"
        }
      ]
    });
  });
  it("window longer than 30 days", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"ends_at":"2026-03-15T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "ends_at"
          ],
          "message": "window may not be longer than 30 days"
        }
      ]
    });
  });
  it("starts_at in the past", async () => {
    // DIVERGES: hand-built issues entry (code 'custom'), not a zod-native issue.
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"starts_at":"2025-12-01T00:00:00.000Z"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "ends_at"
          ],
          "message": "window may not be longer than 30 days"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"bogus":1} });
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
    const res = await send(app, "PATCH", "/maintenance/1", { json: {"title":"x","bogus":1} });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "id": 1,
      "service_id": 1,
      "title": "x",
      "description": "",
      "starts_at": "2026-01-02T00:00:00.000Z",
      "ends_at": "2026-01-02T01:00:00.000Z",
      "canceled_at": null,
      "created_at": "2026-01-01T00:00:00.000Z",
      "updated_at": "2026-01-01T00:00:00.000Z",
      "state": "scheduled"
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "PATCH", "/maintenance/999", { json: {} });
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
    const res = await send(app, "PATCH", "/maintenance/abc", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/maintenance/0", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/maintenance/-1", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/maintenance/1.5", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 1.5 not found"
    });
  });
});

describe("POST /maintenance/:id/cancel", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/maintenance/abc/cancel");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/maintenance/0/cancel");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/maintenance/-1/cancel");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/maintenance/1.5/cancel");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "maintenance window 1.5 not found"
    });
  });
});

describe("POST /incidents/:id/postmortem", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/abc/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/0/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/-1/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/1.5/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("GET /incidents/:id/postmortem", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/abc/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/0/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/-1/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/1.5/postmortem");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("GET /postmortems/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("PATCH /postmortems/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { raw: "" });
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
    const res = await send(app, "PATCH", "/postmortems/1", { raw: "{" });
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
    const res = await send(app, "PATCH", "/postmortems/1", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [],
          "message": "at least one field is required"
        }
      ]
    });
  });
  it("summary wrong type", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"summary":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "summary"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("timeline wrong type", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"timeline":"x"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "timeline"
          ],
          "message": "Invalid input: expected array, received string"
        }
      ]
    });
  });
  it("timeline entry bad kind", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"timeline":[{"at":"2026-01-01T00:00:00.000Z","kind":"other","text":"x"}]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "note",
            "status_change",
            "escalation"
          ],
          "path": [
            "timeline",
            0,
            "kind"
          ],
          "message": "Invalid option: expected one of \"note\"|\"status_change\"|\"escalation\""
        }
      ]
    });
  });
  it("timeline entry bad at", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"timeline":[{"at":"yesterday","kind":"note","text":"x"}]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$/",
          "path": [
            "timeline",
            0,
            "at"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("timeline entry blank text", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"timeline":[{"at":"2026-01-01T00:00:00.000Z","kind":"note","text":" "}]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "timeline",
            0,
            "text"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("timeline entry extra field", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"timeline":[{"at":"2026-01-01T00:00:00.000Z","kind":"note","text":"x","bogus":1}]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "unrecognized_keys",
          "keys": [
            "bogus"
          ],
          "path": [
            "timeline",
            0
          ],
          "message": "Unrecognized key: \"bogus\""
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/postmortems/1", { json: {"bogus":1} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "unrecognized_keys",
          "keys": [
            "bogus"
          ],
          "path": [],
          "message": "Unrecognized key: \"bogus\""
        },
        {
          "code": "custom",
          "path": [],
          "message": "at least one field is required"
        }
      ]
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "PATCH", "/postmortems/999", { json: {} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 999 not found"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/postmortems/abc", { json: {"summary":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/postmortems/0", { json: {"summary":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/postmortems/-1", { json: {"summary":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/postmortems/1.5", { json: {"summary":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("POST /postmortems/:id/submit", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/abc/submit");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/0/submit");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/-1/submit");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/1.5/submit");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("POST /postmortems/:id/publish", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/abc/publish");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/0/publish");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/-1/publish");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/1.5/publish");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("POST /postmortems/:id/return", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/abc/return");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/0/return");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/-1/return");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/1.5/return");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("POST /postmortems/:id/action-items", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { raw: "" });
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
    const res = await send(app, "POST", "/postmortems/1/action-items", { raw: "{" });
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
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "owner_email"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "due_date"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("missing due_date", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":"t","owner_email":"a@b.co"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "due_date"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("title wrong type", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":5,"owner_email":"a@b.co","due_date":"2026-02-01"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("title 201 chars", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","owner_email":"a@b.co","due_date":"2026-02-01"} });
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
            "title"
          ],
          "message": "Too big: expected string to have <=200 characters"
        }
      ]
    });
  });
  it("bad email", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":"t","owner_email":"nope","due_date":"2026-02-01"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "email",
          "pattern": "/^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$/",
          "path": [
            "owner_email"
          ],
          "message": "Invalid email address"
        }
      ]
    });
  });
  it("bad due_date", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-30"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "due_date"
          ],
          "message": "due_date must be a valid YYYY-MM-DD date"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "POST", "/postmortems/1/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-01","bogus":1} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "unrecognized_keys",
          "keys": [
            "bogus"
          ],
          "path": [],
          "message": "Unrecognized key: \"bogus\""
        }
      ]
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "POST", "/postmortems/999/action-items", { json: {} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 999 not found"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/abc/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-01"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/0/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-01"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/-1/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-01"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/postmortems/1.5/action-items", { json: {"title":"t","owner_email":"a@b.co","due_date":"2026-02-01"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("GET /postmortems/:id/action-items", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/abc/action-items");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/0/action-items");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/-1/action-items");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/postmortems/1.5/action-items");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "postmortem 1.5 not found"
    });
  });
});

describe("GET /action-items", () => {
  it("bad overdue", async () => {
    const res = await send(app, "GET", "/action-items?overdue=yes");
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
            "overdue"
          ],
          "message": "Invalid option: expected one of \"true\"|\"false\""
        }
      ]
    });
  });
  it("bad status", async () => {
    const res = await send(app, "GET", "/action-items?status=closed");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "open",
            "done"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"open\"|\"done\""
        }
      ]
    });
  });
  it("blank owner", async () => {
    const res = await send(app, "GET", "/action-items?owner=");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "owner"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/action-items?service_id=abc");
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
    const res = await send(app, "GET", "/action-items?service_id=0");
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
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/action-items?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "postmortem_id": 1,
        "title": "t",
        "owner_email": "a@b.co",
        "due_date": "2026-02-01",
        "status": "open",
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
        "completed_at": null,
        "incident_id": 1,
        "service_id": 1,
        "service_name": "api",
        "overdue": false
      }
    ]);
  });
});

describe("PATCH /action-items/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { raw: "" });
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
    const res = await send(app, "PATCH", "/action-items/1", { raw: "{" });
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
    const res = await send(app, "PATCH", "/action-items/1", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [],
          "message": "at least one field is required"
        }
      ]
    });
  });
  it("bad status", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { json: {"status":"closed"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "open",
            "done"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"open\"|\"done\""
        }
      ]
    });
  });
  it("title wrong type", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { json: {"title":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("bad email", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { json: {"owner_email":"nope"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "email",
          "pattern": "/^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$/",
          "path": [
            "owner_email"
          ],
          "message": "Invalid email address"
        }
      ]
    });
  });
  it("bad due_date", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { json: {"due_date":"2026-02-30"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "due_date"
          ],
          "message": "due_date must be a valid YYYY-MM-DD date"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/action-items/1", { json: {"bogus":1} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "unrecognized_keys",
          "keys": [
            "bogus"
          ],
          "path": [],
          "message": "Unrecognized key: \"bogus\""
        },
        {
          "code": "custom",
          "path": [],
          "message": "at least one field is required"
        }
      ]
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "PATCH", "/action-items/999", { json: {} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item 999 not found"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/action-items/abc", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/action-items/0", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/action-items/-1", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/action-items/1.5", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item 1.5 not found"
    });
  });
});

describe("DELETE /action-items/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/action-items/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/action-items/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/action-items/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/action-items/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "action item 1.5 not found"
    });
  });
});

describe("GET /services/:id/slo", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc/slo");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0/slo");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1/slo");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5/slo");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("GET /services/:id/alerts", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc/alerts");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0/alerts");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1/alerts");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5/alerts");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

