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

describe("POST /services", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/services", { raw: "" });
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
    const res = await send(app, "POST", "/services", { raw: "{" });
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
    const res = await send(app, "POST", "/services", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "name"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "owner_team"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("missing owner_team", async () => {
    const res = await send(app, "POST", "/services", { json: {"name":"x"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "owner_team"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("wrong type name", async () => {
    const res = await send(app, "POST", "/services", { json: {"name":5,"owner_team":"c"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "name"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("blank name", async () => {
    const res = await send(app, "POST", "/services", { json: {"name":"  ","owner_team":"c"} });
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
            "name"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (201), not rejected.
    const res = await send(app, "POST", "/services", { json: {"name":"x","owner_team":"c","bogus":1} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      "id": 2,
      "name": "x",
      "owner_team": "c",
      "priority": 3,
      "escalation_timeout_minutes": 15,
      "slo_target": 99.9,
      "archived_at": null
    });
  });
  it("array body", async () => {
    const res = await send(app, "POST", "/services", { json: [] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received array"
        }
      ]
    });
  });
});

describe("GET /services/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("PATCH /services/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/services/1", { raw: "" });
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
    const res = await send(app, "PATCH", "/services/1", { raw: "{" });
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
    const res = await send(app, "PATCH", "/services/1", { json: {} });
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
  it("wrong type priority", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"priority":"high"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "number",
          "code": "invalid_type",
          "path": [
            "priority"
          ],
          "message": "Invalid input: expected number, received string"
        }
      ]
    });
  });
  it("priority 0", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"priority":0} });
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
            "priority"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
  it("priority 6", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"priority":6} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_big",
          "maximum": 5,
          "inclusive": true,
          "path": [
            "priority"
          ],
          "message": "Too big: expected number to be <=5"
        }
      ]
    });
  });
  it("priority 1.5", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"priority":1.5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "int",
          "format": "safeint",
          "code": "invalid_type",
          "path": [
            "priority"
          ],
          "message": "Invalid input: expected int, received number"
        }
      ]
    });
  });
  it("escalation_timeout_minutes 1441", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"escalation_timeout_minutes":1441} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_big",
          "maximum": 1440,
          "inclusive": true,
          "path": [
            "escalation_timeout_minutes"
          ],
          "message": "Too big: expected number to be <=1440"
        }
      ]
    });
  });
  it("slo_target 89", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"slo_target":89} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_small",
          "minimum": 90,
          "inclusive": true,
          "path": [
            "slo_target"
          ],
          "message": "Too small: expected number to be >=90"
        }
      ]
    });
  });
  it("slo_target 100", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"slo_target":100} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "number",
          "code": "too_big",
          "maximum": 99.999,
          "inclusive": true,
          "path": [
            "slo_target"
          ],
          "message": "Too big: expected number to be <=99.999"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/services/1", { json: {"bogus":1} });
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
    const res = await send(app, "PATCH", "/services/1", { json: {"name":"x","bogus":1} });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "id": 1,
      "name": "x",
      "owner_team": "core",
      "priority": 3,
      "escalation_timeout_minutes": 15,
      "slo_target": 99.9,
      "archived_at": null
    });
  });
  it("unknown id with valid body", async () => {
    const res = await send(app, "PATCH", "/services/999", { json: {"name":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 999 not found"
    });
  });
  it("unknown id with invalid body", async () => {
    const res = await send(app, "PATCH", "/services/999", { json: {"priority":0} });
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
            "priority"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/services/abc", { json: {"name":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/services/0", { json: {"name":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/services/-1", { json: {"name":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/services/1.5", { json: {"name":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
  it("bad id with invalid body", async () => {
    const res = await send(app, "PATCH", "/services/abc", { json: {"priority":0} });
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
            "priority"
          ],
          "message": "Too small: expected number to be >=1"
        }
      ]
    });
  });
});

describe("PUT /services/:id/rotation", () => {
  it("empty body", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { raw: "" });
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
    const res = await send(app, "PUT", "/services/1/rotation", { raw: "{" });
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
    const res = await send(app, "PUT", "/services/1/rotation", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "people"
          ],
          "message": "Invalid input: expected array, received undefined"
        },
        {
          "code": "invalid_value",
          "values": [
            "sunday",
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday"
          ],
          "path": [
            "handover_weekday"
          ],
          "message": "Invalid option: expected one of \"sunday\"|\"monday\"|\"tuesday\"|\"wednesday\"|\"thursday\"|\"friday\"|\"saturday\""
        }
      ]
    });
  });
  it("missing handover_weekday", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "sunday",
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday"
          ],
          "path": [
            "handover_weekday"
          ],
          "message": "Invalid option: expected one of \"sunday\"|\"monday\"|\"tuesday\"|\"wednesday\"|\"thursday\"|\"friday\"|\"saturday\""
        }
      ]
    });
  });
  it("empty people", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[],"handover_weekday":"monday"} });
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
            "people"
          ],
          "message": "Too small: expected array to have >=1 items"
        }
      ]
    });
  });
  it("51 people", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"p0","email":"p0@b.co"},{"name":"p1","email":"p1@b.co"},{"name":"p2","email":"p2@b.co"},{"name":"p3","email":"p3@b.co"},{"name":"p4","email":"p4@b.co"},{"name":"p5","email":"p5@b.co"},{"name":"p6","email":"p6@b.co"},{"name":"p7","email":"p7@b.co"},{"name":"p8","email":"p8@b.co"},{"name":"p9","email":"p9@b.co"},{"name":"p10","email":"p10@b.co"},{"name":"p11","email":"p11@b.co"},{"name":"p12","email":"p12@b.co"},{"name":"p13","email":"p13@b.co"},{"name":"p14","email":"p14@b.co"},{"name":"p15","email":"p15@b.co"},{"name":"p16","email":"p16@b.co"},{"name":"p17","email":"p17@b.co"},{"name":"p18","email":"p18@b.co"},{"name":"p19","email":"p19@b.co"},{"name":"p20","email":"p20@b.co"},{"name":"p21","email":"p21@b.co"},{"name":"p22","email":"p22@b.co"},{"name":"p23","email":"p23@b.co"},{"name":"p24","email":"p24@b.co"},{"name":"p25","email":"p25@b.co"},{"name":"p26","email":"p26@b.co"},{"name":"p27","email":"p27@b.co"},{"name":"p28","email":"p28@b.co"},{"name":"p29","email":"p29@b.co"},{"name":"p30","email":"p30@b.co"},{"name":"p31","email":"p31@b.co"},{"name":"p32","email":"p32@b.co"},{"name":"p33","email":"p33@b.co"},{"name":"p34","email":"p34@b.co"},{"name":"p35","email":"p35@b.co"},{"name":"p36","email":"p36@b.co"},{"name":"p37","email":"p37@b.co"},{"name":"p38","email":"p38@b.co"},{"name":"p39","email":"p39@b.co"},{"name":"p40","email":"p40@b.co"},{"name":"p41","email":"p41@b.co"},{"name":"p42","email":"p42@b.co"},{"name":"p43","email":"p43@b.co"},{"name":"p44","email":"p44@b.co"},{"name":"p45","email":"p45@b.co"},{"name":"p46","email":"p46@b.co"},{"name":"p47","email":"p47@b.co"},{"name":"p48","email":"p48@b.co"},{"name":"p49","email":"p49@b.co"},{"name":"p50","email":"p50@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "array",
          "code": "too_big",
          "maximum": 50,
          "inclusive": true,
          "path": [
            "people"
          ],
          "message": "Too big: expected array to have <=50 items"
        }
      ]
    });
  });
  it("people wrong type", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":"a","handover_weekday":"monday"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "people"
          ],
          "message": "Invalid input: expected array, received string"
        }
      ]
    });
  });
  it("bad email", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"nope"}],"handover_weekday":"monday"} });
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
            "people",
            0,
            "email"
          ],
          "message": "Invalid email address"
        }
      ]
    });
  });
  it("duplicate email", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"},{"name":"b","email":"A@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "people"
          ],
          "message": "duplicate email"
        }
      ]
    });
  });
  it("bad weekday", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"someday"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "sunday",
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday"
          ],
          "path": [
            "handover_weekday"
          ],
          "message": "Invalid option: expected one of \"sunday\"|\"monday\"|\"tuesday\"|\"wednesday\"|\"thursday\"|\"friday\"|\"saturday\""
        }
      ]
    });
  });
  it("bad start_date", async () => {
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday","start_date":"2026-02-30"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "start_date"
          ],
          "message": "must be a valid YYYY-MM-DD date"
        }
      ]
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "PUT", "/services/1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday","bogus":1} });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "people": [
        {
          "name": "a",
          "email": "a@b.co"
        }
      ],
      "handover_weekday": "monday",
      "start_date": "2026-01-01"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PUT", "/services/abc/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PUT", "/services/0/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PUT", "/services/-1/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PUT", "/services/1.5/rotation", { json: {"people":[{"name":"a","email":"a@b.co"}],"handover_weekday":"monday"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("GET /services/:id/rotation", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc/rotation");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0/rotation");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1/rotation");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5/rotation");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("GET /services/:id/on-call", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/abc/on-call");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/0/on-call");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/-1/on-call");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/services/1.5/on-call");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("DELETE /services/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/services/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/services/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/services/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "DELETE", "/services/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "service 1.5 not found"
    });
  });
});

describe("POST /oncall/:team/rotation", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { raw: "" });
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
    const res = await send(app, "POST", "/oncall/core/rotation", { raw: "{" });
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
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "people"
          ],
          "message": "Invalid input: expected array, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "rotation_start"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("missing rotation_start", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":["a"]} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "rotation_start"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("empty people", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":[],"rotation_start":"2026-01-01"} });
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
            "people"
          ],
          "message": "Too small: expected array to have >=1 items"
        }
      ]
    });
  });
  it("people wrong type", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":"a","rotation_start":"2026-01-01"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "array",
          "code": "invalid_type",
          "path": [
            "people"
          ],
          "message": "Invalid input: expected array, received string"
        }
      ]
    });
  });
  it("bad rotation_start", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":["a"],"rotation_start":"2026-13-01"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "custom",
          "path": [
            "rotation_start"
          ],
          "message": "must be a valid YYYY-MM-DD date"
        }
      ]
    });
  });
  it("rotation_start wrong type", async () => {
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":["a"],"rotation_start":20260101} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "rotation_start"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "POST", "/oncall/core/rotation", { json: {"people":["a"],"rotation_start":"2026-01-01","bogus":1} });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "team": "core",
      "people": [
        "a"
      ],
      "rotation_start": "2026-01-01"
    });
  });
});

describe("POST /incidents", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/incidents", { raw: "" });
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
    const res = await send(app, "POST", "/incidents", { raw: "{" });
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
    const res = await send(app, "POST", "/incidents", { json: {} });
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
          "message": "Invalid input: expected number, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "title"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "code": "invalid_value",
          "values": [
            "SEV1",
            "SEV2",
            "SEV3",
            "SEV4"
          ],
          "path": [
            "severity"
          ],
          "message": "Invalid option: expected one of \"SEV1\"|\"SEV2\"|\"SEV3\"|\"SEV4\""
        }
      ]
    });
  });
  it("missing title", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1,"severity":"SEV3"} });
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
        }
      ]
    });
  });
  it("service_id wrong type", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":"1","title":"t","severity":"SEV3"} });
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
  it("service_id 0", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":0,"title":"t","severity":"SEV3"} });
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
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1.5,"title":"t","severity":"SEV3"} });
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
  it("bad severity", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1,"title":"t","severity":"SEV9"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "SEV1",
            "SEV2",
            "SEV3",
            "SEV4"
          ],
          "path": [
            "severity"
          ],
          "message": "Invalid option: expected one of \"SEV1\"|\"SEV2\"|\"SEV3\"|\"SEV4\""
        }
      ]
    });
  });
  it("blank title", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1,"title":" ","severity":"SEV3"} });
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
            "title"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("force_severity wrong type", async () => {
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1,"title":"t","severity":"SEV3","force_severity":"yes"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "boolean",
          "code": "invalid_type",
          "path": [
            "force_severity"
          ],
          "message": "Invalid input: expected boolean, received string"
        }
      ]
    });
  });
  it("unknown service_id", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "POST", "/incidents", { json: {"service_id":999,"title":"t","severity":"SEV3"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "unknown service_id"
    });
  });
  it("extra field", async () => {
    // DIVERGES: unknown field/param is silently ignored (201), not rejected.
    const res = await send(app, "POST", "/incidents", { json: {"service_id":1,"title":"t","severity":"SEV3","bogus":1} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      "id": 2,
      "service_id": 1,
      "title": "t",
      "severity": "SEV3",
      "status": "triggered",
      "created_at": "2026-01-01T00:00:00.000Z",
      "acknowledged_at": null,
      "acknowledged_by": null,
      "resolved_at": null,
      "responder": null,
      "resolved_by": null,
      "owner_name": null,
      "owner_email": null,
      "tags": [],
      "watchers": [],
      "escalationCount": 0,
      "severity_capped_from": null
    });
  });
});

describe("GET /incidents", () => {
  it("bad status", async () => {
    const res = await send(app, "GET", "/incidents?status=open");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "triggered",
            "acknowledged",
            "resolved"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"triggered\"|\"acknowledged\"|\"resolved\""
        }
      ]
    });
  });
  it("bad severity", async () => {
    const res = await send(app, "GET", "/incidents?severity=SEV9");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "SEV1",
            "SEV2",
            "SEV3",
            "SEV4"
          ],
          "path": [
            "severity",
            0
          ],
          "message": "Invalid option: expected one of \"SEV1\"|\"SEV2\"|\"SEV3\"|\"SEV4\""
        }
      ]
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/incidents?service_id=abc");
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
    const res = await send(app, "GET", "/incidents?service_id=0");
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
    const res = await send(app, "GET", "/incidents?service_id=1.5");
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
  it("blank owner", async () => {
    const res = await send(app, "GET", "/incidents?owner=");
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
  it("unknown query param", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/incidents?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "id": 1,
        "service_id": 1,
        "title": "down",
        "severity": "SEV1",
        "status": "resolved",
        "created_at": "2026-01-01T00:00:00.000Z",
        "acknowledged_at": "2026-01-01T00:00:00.000Z",
        "acknowledged_by": null,
        "resolved_at": "2026-01-01T00:00:00.000Z",
        "responder": null,
        "resolved_by": null,
        "owner_name": null,
        "owner_email": null,
        "tags": []
      }
    ]);
  });
});

describe("GET /incidents/:id", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/abc");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/0");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/-1");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/1.5");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("PATCH /incidents/:id", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { raw: "" });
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
    const res = await send(app, "PATCH", "/incidents/1", { raw: "{" });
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
    const res = await send(app, "PATCH", "/incidents/1", { json: {} });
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
  it("wrong type title", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"title":5} });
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
  it("bad severity", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"severity":"SEV9"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "SEV1",
            "SEV2",
            "SEV3",
            "SEV4"
          ],
          "path": [
            "severity"
          ],
          "message": "Invalid option: expected one of \"SEV1\"|\"SEV2\"|\"SEV3\"|\"SEV4\""
        }
      ]
    });
  });
  it("responder wrong type", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"responder":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "responder"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("blank responder", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"responder":""} });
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
            "responder"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("extra field status", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"status":"resolved"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "unrecognized_keys",
          "keys": [
            "status"
          ],
          "path": [],
          "message": "Unrecognized key: \"status\""
        },
        {
          "code": "custom",
          "path": [],
          "message": "at least one field required"
        }
      ]
    });
  });
  it("extra field alongside valid", async () => {
    const res = await send(app, "PATCH", "/incidents/1", { json: {"title":"x","bogus":1} });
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
    const res = await send(app, "PATCH", "/incidents/999", { json: {} });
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
    const res = await send(app, "PATCH", "/incidents/abc", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/0", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/-1", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/1.5", { json: {"title":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
  it("bad id with invalid body", async () => {
    const res = await send(app, "PATCH", "/incidents/abc", { json: {} });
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
});

describe("PATCH /incidents/:id/owner", () => {
  it("empty body", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { raw: "" });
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
    const res = await send(app, "PATCH", "/incidents/1/owner", { raw: "{" });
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
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "name"
          ],
          "message": "Invalid input: expected string, received undefined"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "email"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("missing email", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: {"name":"a"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "email"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("bad email", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: {"name":"a","email":"nope"} });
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
            "email"
          ],
          "message": "Invalid email address"
        }
      ]
    });
  });
  it("wrong type name", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: {"name":5,"email":"a@b.co"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "name"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("string body", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: "x" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "object",
          "code": "invalid_type",
          "path": [],
          "message": "Invalid input: expected object, received string"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "PATCH", "/incidents/1/owner", { json: {"name":"a","email":"a@b.co","bogus":1} });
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
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/abc/owner", { json: {"name":"a","email":"a@b.co"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/0/owner", { json: {"name":"a","email":"a@b.co"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/-1/owner", { json: {"name":"a","email":"a@b.co"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "PATCH", "/incidents/1.5/owner", { json: {"name":"a","email":"a@b.co"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("POST /incidents/:id/acknowledge", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/abc/acknowledge");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/0/acknowledge");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/-1/acknowledge");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/1.5/acknowledge");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("POST /incidents/:id/resolve", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/abc/resolve");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/0/resolve");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/-1/resolve");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/1.5/resolve");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("POST /incidents/:id/timeline", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/incidents/1/timeline", { raw: "" });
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
    const res = await send(app, "POST", "/incidents/1/timeline", { raw: "{" });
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
    const res = await send(app, "POST", "/incidents/1/timeline", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "body"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("wrong type body", async () => {
    const res = await send(app, "POST", "/incidents/1/timeline", { json: {"body":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "body"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("blank body", async () => {
    const res = await send(app, "POST", "/incidents/1/timeline", { json: {"body":" "} });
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
            "body"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("author wrong type", async () => {
    const res = await send(app, "POST", "/incidents/1/timeline", { json: {"body":"x","author":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "author"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "POST", "/incidents/1/timeline", { json: {"body":"x","bogus":1} });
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
    const res = await send(app, "POST", "/incidents/999/timeline", { json: {} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 999 not found"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/abc/timeline", { json: {"body":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/0/timeline", { json: {"body":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/-1/timeline", { json: {"body":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/1.5/timeline", { json: {"body":"x"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("GET /incidents/:id/timeline", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/abc/timeline");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/0/timeline");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/-1/timeline");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/1.5/timeline");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("POST /incidents/:id/public-updates", () => {
  it("empty body", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { raw: "" });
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
    const res = await send(app, "POST", "/incidents/1/public-updates", { raw: "{" });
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
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "investigating",
            "identified",
            "monitoring",
            "resolved"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"investigating\"|\"identified\"|\"monitoring\"|\"resolved\""
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "message"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("bad status", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {"status":"open","message":"m"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "code": "invalid_value",
          "values": [
            "investigating",
            "identified",
            "monitoring",
            "resolved"
          ],
          "path": [
            "status"
          ],
          "message": "Invalid option: expected one of \"investigating\"|\"identified\"|\"monitoring\"|\"resolved\""
        }
      ]
    });
  });
  it("missing message", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {"status":"identified"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "message"
          ],
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    });
  });
  it("message wrong type", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {"status":"identified","message":5} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "message"
          ],
          "message": "Invalid input: expected string, received number"
        }
      ]
    });
  });
  it("message 281 chars", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {"status":"identified","message":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"} });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "too_big",
          "maximum": 280,
          "inclusive": true,
          "path": [
            "message"
          ],
          "message": "Too big: expected string to have <=280 characters"
        }
      ]
    });
  });
  it("extra field", async () => {
    const res = await send(app, "POST", "/incidents/1/public-updates", { json: {"status":"identified","message":"m","bogus":1} });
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
    const res = await send(app, "POST", "/incidents/999/public-updates", { json: {} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 999 not found"
    });
  });
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/abc/public-updates", { json: {"status":"identified","message":"m"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/0/public-updates", { json: {"status":"identified","message":"m"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/-1/public-updates", { json: {"status":"identified","message":"m"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "POST", "/incidents/1.5/public-updates", { json: {"status":"identified","message":"m"} });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("GET /incidents/:id/public-updates", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/abc/public-updates");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/0/public-updates");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/-1/public-updates");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/1.5/public-updates");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

describe("GET /incidents/:id/escalations", () => {
  it("path id abc", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/abc/escalations");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident abc not found"
    });
  });
  it("path id 0", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/0/escalations");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 0 not found"
    });
  });
  it("path id -1", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/-1/escalations");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident -1 not found"
    });
  });
  it("path id 1.5", async () => {
    // DIVERGES: a malformed id is a 404, not a 400.
    const res = await send(app, "GET", "/incidents/1.5/escalations");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      "error": "incident 1.5 not found"
    });
  });
});

