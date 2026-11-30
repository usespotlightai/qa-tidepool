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

describe("GET /metrics", () => {
  it("from not a datetime", async () => {
    const res = await send(app, "GET", "/metrics?from=yesterday");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("to not a datetime", async () => {
    const res = await send(app, "GET", "/metrics?to=2026-01-01");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "to"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from without offset", async () => {
    const res = await send(app, "GET", "/metrics?from=2026-01-01T00:00:00");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from after to", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "GET", "/metrics?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must not be after to"
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/metrics?service_id=abc");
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
    const res = await send(app, "GET", "/metrics?service_id=0");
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
    const res = await send(app, "GET", "/metrics?service_id=1.5");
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
    const res = await send(app, "GET", "/metrics?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        "service_id": 1,
        "service_name": "api",
        "incident_count": 0,
        "mtta_seconds": null,
        "mttr_seconds": null
      }
    ]);
  });
});

describe("GET /reports/volume", () => {
  it("from not a datetime", async () => {
    const res = await send(app, "GET", "/reports/volume?from=yesterday");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("to not a datetime", async () => {
    const res = await send(app, "GET", "/reports/volume?to=2026-01-01");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "to"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from without offset", async () => {
    const res = await send(app, "GET", "/reports/volume?from=2026-01-01T00:00:00");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from after to", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "GET", "/reports/volume?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must not be after to"
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/reports/volume?service_id=abc");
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
    const res = await send(app, "GET", "/reports/volume?service_id=0");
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
    const res = await send(app, "GET", "/reports/volume?service_id=1.5");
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
    const res = await send(app, "GET", "/reports/volume?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "from": "2025-12-02T00:00:00.000Z",
      "to": "2026-01-01T00:00:00.000Z",
      "weeks": [
        {
          "week_start": "2025-12-01",
          "total": 0,
          "by_severity": {
            "SEV1": 0,
            "SEV2": 0,
            "SEV3": 0,
            "SEV4": 0
          }
        },
        {
          "week_start": "2025-12-08",
          "total": 0,
          "by_severity": {
            "SEV1": 0,
            "SEV2": 0,
            "SEV3": 0,
            "SEV4": 0
          }
        },
        {
          "week_start": "2025-12-15",
          "total": 0,
          "by_severity": {
            "SEV1": 0,
            "SEV2": 0,
            "SEV3": 0,
            "SEV4": 0
          }
        },
        {
          "week_start": "2025-12-22",
          "total": 0,
          "by_severity": {
            "SEV1": 0,
            "SEV2": 0,
            "SEV3": 0,
            "SEV4": 0
          }
        },
        {
          "week_start": "2025-12-29",
          "total": 1,
          "by_severity": {
            "SEV1": 1,
            "SEV2": 0,
            "SEV3": 0,
            "SEV4": 0
          }
        }
      ]
    });
  });
  it("blank team", async () => {
    const res = await send(app, "GET", "/reports/volume?team=");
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
            "team"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
});

describe("GET /reports/response-times", () => {
  it("from not a datetime", async () => {
    const res = await send(app, "GET", "/reports/response-times?from=yesterday");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("to not a datetime", async () => {
    const res = await send(app, "GET", "/reports/response-times?to=2026-01-01");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "to"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from without offset", async () => {
    const res = await send(app, "GET", "/reports/response-times?from=2026-01-01T00:00:00");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "invalid request",
      "issues": [
        {
          "origin": "string",
          "code": "invalid_format",
          "format": "datetime",
          "pattern": "/^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$/",
          "path": [
            "from"
          ],
          "message": "Invalid ISO datetime"
        }
      ]
    });
  });
  it("from after to", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "GET", "/reports/response-times?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must not be after to"
    });
  });
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/reports/response-times?service_id=abc");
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
    const res = await send(app, "GET", "/reports/response-times?service_id=0");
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
    const res = await send(app, "GET", "/reports/response-times?service_id=1.5");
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
    const res = await send(app, "GET", "/reports/response-times?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "from": "2025-12-02T00:00:00.000Z",
      "to": "2026-01-01T00:00:00.000Z",
      "services": [
        {
          "service_id": 1,
          "service_name": "api",
          "owner_team": "core",
          "incident_count": 1,
          "mtta": {
            "count": 1,
            "median_seconds": 0,
            "p90_seconds": 0
          },
          "mttr": {
            "count": 1,
            "median_seconds": 0,
            "p90_seconds": 0
          }
        }
      ],
      "teams": [
        {
          "team": "core",
          "incident_count": 1,
          "mtta": {
            "count": 1,
            "median_seconds": 0,
            "p90_seconds": 0
          },
          "mttr": {
            "count": 1,
            "median_seconds": 0,
            "p90_seconds": 0
          }
        }
      ]
    });
  });
  it("blank team", async () => {
    const res = await send(app, "GET", "/reports/response-times?team=");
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
            "team"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
});

describe("GET /reports/incidents.csv", () => {
  it("no params", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from is required",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "from"
          ],
          "message": "from is required"
        },
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "to"
          ],
          "message": "to is required"
        }
      ]
    });
  });
  it("missing to", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "to is required",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "to"
          ],
          "message": "to is required"
        }
      ]
    });
  });
  it("missing from", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?to=2026-01-01T00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from is required",
      "issues": [
        {
          "expected": "string",
          "code": "invalid_type",
          "path": [
            "from"
          ],
          "message": "from is required"
        }
      ]
    });
  });
  it("from not a timestamp", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=yesterday&to=2026-01-01T00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must be an ISO-8601 timestamp with an offset",
      "issues": [
        {
          "code": "custom",
          "path": [
            "from"
          ],
          "message": "from must be an ISO-8601 timestamp with an offset"
        }
      ]
    });
  });
  it("from without offset", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00:00&to=2026-01-02T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must be an ISO-8601 timestamp with an offset",
      "issues": [
        {
          "code": "custom",
          "path": [
            "from"
          ],
          "message": "from must be an ISO-8601 timestamp with an offset"
        }
      ]
    });
  });
  it("to without offset", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00:00Z&to=2026-01-02");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "to must be an ISO-8601 timestamp with an offset",
      "issues": [
        {
          "code": "custom",
          "path": [
            "to"
          ],
          "message": "to must be an ISO-8601 timestamp with an offset"
        }
      ]
    });
  });
  it("from after to", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "from must not be after to"
    });
  });
  it("range over 366 days", async () => {
    // DIVERGES: {error} only, no issues.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2024-01-01T00:00:00Z&to=2026-01-01T00:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "range between from and to must not exceed 366 days"
    });
  });
  it("blank team", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00Z&to=2026-01-02T00:00Z&team=");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "team: Too small: expected string to have >=1 characters",
      "issues": [
        {
          "origin": "string",
          "code": "too_small",
          "minimum": 1,
          "inclusive": true,
          "path": [
            "team"
          ],
          "message": "Too small: expected string to have >=1 characters"
        }
      ]
    });
  });
  it("service_id abc", async () => {
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00Z&to=2026-01-02T00:00Z&service_id=abc");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "service_id: Invalid input: expected number, received NaN",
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
    // DIVERGES: error is '<field>: <message>' next to issues, not 'invalid request'.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00Z&to=2026-01-02T00:00Z&service_id=0");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      "error": "service_id: Too small: expected number to be >0",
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
  it("unknown query param (valid range)", async () => {
    // DIVERGES: unknown field/param is silently ignored (200), not rejected.
    const res = await send(app, "GET", "/reports/incidents.csv?from=2026-01-01T00:00Z&to=2026-01-02T00:00Z&bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual("id,service_id,service_name,owner_team,title,severity,status,created_at,acknowledged_at,resolved_at,assignee,owner_name,owner_email\r\n1,1,api,core,down,SEV1,resolved,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z,,,\r\n");
  });
});

describe("GET /public/incidents", () => {
  it("service_id abc", async () => {
    const res = await send(app, "GET", "/public/incidents?service_id=abc");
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
    const res = await send(app, "GET", "/public/incidents?service_id=0");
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
    const res = await send(app, "GET", "/public/incidents?service_id=1.5");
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
    const res = await send(app, "GET", "/public/incidents?bogus=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      "incidents": []
    });
  });
});

