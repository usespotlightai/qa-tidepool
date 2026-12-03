import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { seed, send } from './validation-pins/helpers.js';

// Walks every registered route. Each route must be classified exactly once: either it has an invalid
// input here (and must answer the one 400 shape), or it is exempt with a reason. A new route fails the
// completeness test until someone classifies it, so a route cannot ship with its own 400 shape.

const BAD_QUERY = '?limit=abc&from=nope&service_id=abc&days=abc&status=zzz';

type Invalid = { raw: string } | { query: string };

const INVALID: Record<string, Invalid> = {
  'POST /services': { raw: '{' },
  'PATCH /services/:id': { raw: '{' },
  'PUT /services/:id/rotation': { raw: '{' },
  'POST /incidents': { raw: '{' },
  'GET /incidents': { query: BAD_QUERY },
  'GET /incidents/:id/export': { query: '?format=xml' },
  'PATCH /incidents/:id': { raw: '{' },
  'PATCH /incidents/:id/owner': { raw: '{' },
  'PUT /incidents/:id/tags': { raw: '{' },
  'PUT /incidents/:id/watchers': { raw: '{' },
  'POST /incidents/:id/timeline': { raw: '{' },
  'POST /incidents/:id/public-updates': { raw: '{' },
  'PATCH /postmortems/:id': { raw: '{' },
  'GET /action-items': { query: BAD_QUERY },
  'GET /postmortems': { query: BAD_QUERY },
  'POST /postmortems/:id/action-items': { raw: '{' },
  'PATCH /action-items/:id': { raw: '{' },
  'POST /services/:id/maintenance': { raw: '{' },
  'GET /maintenance': { query: BAD_QUERY },
  'GET /maintenance/overlaps': { query: BAD_QUERY },
  'PATCH /maintenance/:id': { raw: '{' },
  'GET /public/incidents': { query: BAD_QUERY },
  'GET /metrics': { query: BAD_QUERY },
  'GET /reports/response-times': { query: BAD_QUERY },
  'GET /reports/volume': { query: BAD_QUERY },
  'GET /reports/incidents.csv': { query: BAD_QUERY },
  'GET /reports/weekly': { query: BAD_QUERY },
  'POST /probes/results': { raw: '{' },
  'POST /oncall/:team/rotation': { raw: '{' },
  'POST /webhooks': { raw: '{' },
  'GET /webhooks': { query: BAD_QUERY },
  'PATCH /webhooks/:id': { raw: '{' },
  'GET /webhooks/:id/deliveries': { query: BAD_QUERY },
  'POST /teams/:team/channels': { raw: '{' },
  'PATCH /teams/:team/channels/:channelId': { raw: '{' },
};

const NO_INPUT: Record<string, string> = {
  'GET /health': 'no input',
  'GET /healthz': 'no input',
  'GET /healthz/ping': 'no input',
  'GET /services': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/rotation': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/on-call': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/stats': 'reads no body or query; only a malformed id (404 by design) can fail',
  'DELETE /services/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /services/:id/archive': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /services/:id/unarchive': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /incidents/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /incidents/:id/acknowledge': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /incidents/:id/reopen': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /incidents/:id/resolve': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /incidents/:id/timeline': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /incidents/:id/public-updates': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /incidents/:id/escalations': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /incidents/:id/postmortem': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /incidents/:id/postmortem': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /postmortems/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /postmortems/:id/submit': '400 is a state precondition ({error, missing}), not input validation',
  'POST /postmortems/:id/return': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /postmortems/:id/publish': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /action-items/summary': 'reads no body or query, so there is no 400 path',
  'GET /postmortems/:id/action-items': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'DELETE /action-items/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /slo': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/slo': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/alerts': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /services/:id/maintenance': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /maintenance/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /maintenance/:id/services': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /maintenance/:id/cancel': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /public/status': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /public/uptime': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /probes': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /oncall': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /oncall/:team/next': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /oncall/:team': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /webhooks/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'DELETE /webhooks/:id': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /webhooks/:id/pause': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /webhooks/:id/resume': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /webhooks/:id/ping': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /webhooks/:id/deliveries/:deliveryId': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'POST /webhooks/:id/deliveries/:deliveryId/redeliver': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /teams/:team/channels': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'GET /teams/:team/channels/:channelId': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
  'DELETE /teams/:team/channels/:channelId': 'reads no body or query; only a malformed id (404 by design) or a state conflict can fail',
};

let app: Hono;
beforeEach(async () => {
  app = await seed();
});

const routeKeys = (a: Hono): string[] => [
  ...new Set(a.routes.filter((r) => r.method !== 'ALL' && r.path !== '/*').map((r) => `${r.method} ${r.path}`)),
];
const concrete = (path: string): string => path.replace(/:team/, 'core').replace(/:\w+/g, '1');

describe('uniform 400 body', () => {
  it('classifies every registered route exactly once', () => {
    const keys = routeKeys(app);
    const both = keys.filter((k) => k in INVALID && k in NO_INPUT);
    const unclassified = keys.filter((k) => !(k in INVALID) && !(k in NO_INPUT));
    const stale = [...Object.keys(INVALID), ...Object.keys(NO_INPUT)].filter((k) => !keys.includes(k));
    expect({ both, unclassified, stale }).toEqual({ both: [], unclassified: [], stale: [] });
  });

  it.each(Object.entries(INVALID))('%s answers {error:"invalid request", issues}', async (key, input) => {
    const [method, path] = key.split(' ') as [string, string];
    const url = concrete(path) + ('query' in input ? input.query : '');
    const res = await send(app, method, url, 'raw' in input ? { raw: input.raw } : {});
    expect(res.status).toBe(400);
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['error', 'issues']);
    expect(body.error).toBe('invalid request');
    expect(Array.isArray(body.issues) && body.issues.length > 0).toBe(true);
  });
});
