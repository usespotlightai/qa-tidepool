import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const HEADER = 'id,service_id,service_name,owner_team,title,severity,status,created_at,acknowledged_at,resolved_at,responder,owner_name,owner_email';
let app: Hono;
let db: Db;

const addService = (name: string, team: string) =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, team).lastInsertRowid);
const addIncident = (svc: number, createdAt: string, over: Record<string, string | null> = {}) => {
  const v = { title: 't', severity: 'SEV2', status: 'triggered', acknowledged_at: null, resolved_at: null, responder: null, owner_name: null, owner_email: null, ...over };
  return Number(
    db
      .prepare(
        'INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at, responder, owner_name, owner_email) VALUES (?,?,?,?,?,?,?,?,?,?)',
      )
      .run(svc, v.title, v.severity, v.status, createdAt, v.acknowledged_at, v.resolved_at, v.responder, v.owner_name, v.owner_email).lastInsertRowid,
  );
};
const get = (qs: string) => app.request(`/reports/incidents.csv?${qs}`);
const lines = async (qs: string) => {
  const res = await get(qs);
  expect(res.status).toBe(200);
  return (await res.text()).split('\r\n').slice(0, -1);
};
const idsOf = async (qs: string) => (await lines(qs)).slice(1).map((l) => Number(l.split(',')[0]));
const RANGE = 'from=2026-03-01T00:00:00Z&to=2026-03-31T23:59:59.999Z';

let svcA: number;
let svcB: number;
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db);
  svcA = addService('checkout', 'payments');
  svcB = addService('search', 'discovery');
});

describe('GET /reports/incidents.csv', () => {
  it('returns csv headers with UTC dates in the filename', async () => {
    const res = await get('from=2026-03-01T01:00:00%2B02:00&to=2026-03-10T00:30:00-02:00');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="incidents-2026-02-28_2026-03-10.csv"');
  });

  it('returns only the header row when empty', async () => {
    expect(await (await get(RANGE)).text()).toBe(`${HEADER}\r\n`);
  });

  it('writes a full row and nulls as empty cells', async () => {
    const id = addIncident(svcA, '2026-03-05T10:00:00.000Z', {
      title: 'Down', severity: 'SEV1', status: 'resolved', acknowledged_at: '2026-03-05T10:05:00.000Z',
      resolved_at: '2026-03-05T11:00:00.000Z', responder: 'bob', owner_name: 'Ann', owner_email: 'ann@x.io',
    });
    const bare = addIncident(svcA, '2026-03-06T10:00:00.000Z');
    expect(await lines(RANGE)).toEqual([
      HEADER,
      `${id},${svcA},checkout,payments,Down,SEV1,resolved,2026-03-05T10:00:00.000Z,2026-03-05T10:05:00.000Z,2026-03-05T11:00:00.000Z,bob,Ann,ann@x.io`,
      `${bare},${svcA},checkout,payments,t,SEV2,triggered,2026-03-06T10:00:00.000Z,,,,,`,
    ]);
  });

  it('quotes and guards cells end to end', async () => {
    addIncident(svcA, '2026-03-05T10:00:00.000Z', { title: 'a, "b"\nc' });
    addIncident(svcA, '2026-03-06T10:00:00.000Z', { title: '=HYPERLINK("x")', responder: '@bob' });
    const body = await (await get(RANGE)).text();
    expect(body).toContain(',"a, ""b""\nc",');
    expect(body).toContain(`,"'=HYPERLINK(""x"")",`);
    expect(body).toContain(",'@bob,");
  });

  it('hides loadtest- services by default and includes them with include_loadtest=true', async () => {
    const lt = addService('loadtest-api', 'payments');
    const upper = addService('Loadtest-x', 'payments');
    const suffix = addService('xloadtest-', 'payments');
    const a = addIncident(svcA, '2026-03-05T00:00:00.000Z');
    const l = addIncident(lt, '2026-03-06T00:00:00.000Z');
    const u = addIncident(upper, '2026-03-07T00:00:00.000Z');
    const s = addIncident(suffix, '2026-03-08T00:00:00.000Z');
    expect(await idsOf(RANGE)).toEqual([a, u, s]);
    expect(await idsOf(`${RANGE}&include_loadtest=false`)).toEqual([a, u, s]);
    expect(await idsOf(`${RANGE}&include_loadtest=true`)).toEqual([a, l, u, s]);
  });

  it('rejects other include_loadtest values with 400 and no-store', async () => {
    for (const v of ['yes', 'TRUE', '']) {
      const res = await get(`${RANGE}&include_loadtest=${v}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('orders by created_at then id', async () => {
    const late = addIncident(svcA, '2026-03-09T00:00:00.000Z');
    const t1 = addIncident(svcA, '2026-03-05T00:00:00.000Z');
    const t2 = addIncident(svcB, '2026-03-05T00:00:00.000Z');
    expect(await idsOf(RANGE)).toEqual([t1, t2, late]);
  });

  it('is inclusive at both ends, with offsets normalized', async () => {
    const before = addIncident(svcA, '2026-03-01T00:59:59.999Z');
    const atFrom = addIncident(svcA, '2026-03-01T01:00:00.000Z');
    const atTo = addIncident(svcA, '2026-03-02T01:00:00.000Z');
    const after = addIncident(svcA, '2026-03-02T01:00:00.001Z');
    expect(await idsOf('from=2026-03-01T03:00:00%2B02:00&to=2026-03-02T03:00:00%2B02:00')).toEqual([atFrom, atTo]);
    expect([before, after]).not.toContain(atFrom);
  });

  it('filters by team, service_id and both', async () => {
    const a = addIncident(svcA, '2026-03-05T00:00:00.000Z');
    const b = addIncident(svcB, '2026-03-06T00:00:00.000Z');
    expect(await idsOf(`${RANGE}&team=payments`)).toEqual([a]);
    expect(await idsOf(`${RANGE}&team=Payments`)).toEqual([]);
    expect(await idsOf(`${RANGE}&service_id=${svcB}`)).toEqual([b]);
    expect(await idsOf(`${RANGE}&team=payments&service_id=${svcB}`)).toEqual([]);
  });

  it('filters by repeatable severity, ordered, deduped, and ANDed with team/service_id', async () => {
    const a = addIncident(svcA, '2026-03-01T00:00:03Z', { severity: 'SEV1' });
    const b = addIncident(svcA, '2026-03-01T00:00:01Z', { severity: 'SEV2' });
    addIncident(svcA, '2026-03-01T00:00:02Z', { severity: 'SEV3' });
    const d = addIncident(svcB, '2026-03-01T00:00:00Z', { severity: 'SEV1' });
    expect(await idsOf(`${RANGE}&severity=SEV1`)).toEqual([d, a]);
    expect(await idsOf(`${RANGE}&severity=SEV1&severity=SEV2`)).toEqual([d, b, a]);
    expect(await idsOf(`${RANGE}&severity=SEV1&severity=SEV1`)).toEqual([d, a]);
    expect(await idsOf(`${RANGE}&severity=SEV1&severity=SEV2&team=payments`)).toEqual([b, a]);
    expect(await idsOf(`${RANGE}&severity=SEV1&service_id=${svcB}`)).toEqual([d]);
    expect(await idsOf(`${RANGE}&severity=SEV4`)).toEqual([]);
    expect(await (await get(`${RANGE}&severity=SEV4`)).text()).toBe(`${HEADER}\r\n`);
    expect(await idsOf(RANGE)).toHaveLength(4);
  });

  it.each(['SEV9', 'sev1', 'SEV1,SEV2'])('rejects severity=%s with 400 naming severity', async (v) => {
    const res = await get(`${RANGE}&severity=${v}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues[0]?.path[0]).toBe('severity');
  });

  it('filters by repeatable status, ordered, deduped, and ANDed with team/service_id/severity', async () => {
    const a = addIncident(svcA, '2026-03-01T00:00:03Z', { status: 'triggered' });
    const b = addIncident(svcA, '2026-03-01T00:00:01Z', { status: 'acknowledged', severity: 'SEV1' });
    const c = addIncident(svcA, '2026-03-01T00:00:02Z', { status: 'resolved' });
    const d = addIncident(svcB, '2026-03-01T00:00:00Z', { status: 'triggered' });
    expect(await idsOf(`${RANGE}&status=triggered`)).toEqual([d, a]);
    expect(await idsOf(`${RANGE}&status=triggered&status=resolved`)).toEqual([d, c, a]);
    expect(await idsOf(`${RANGE}&status=triggered&status=triggered`)).toEqual([d, a]);
    expect(await idsOf(`${RANGE}&status=triggered&status=acknowledged&team=payments`)).toEqual([b, a]);
    expect(await idsOf(`${RANGE}&status=triggered&service_id=${svcB}`)).toEqual([d]);
    expect(await idsOf(`${RANGE}&status=triggered&status=acknowledged&severity=SEV1`)).toEqual([b]);
    expect(await idsOf(RANGE)).toHaveLength(4);
  });

  it('returns only the header row when no incident has the status', async () => {
    addIncident(svcA, '2026-03-05T00:00:00Z', { status: 'triggered' });
    expect(await (await get(`${RANGE}&status=resolved`)).text()).toBe(`${HEADER}\r\n`);
  });

  it.each(['paused', 'Resolved', 'triggered,resolved', ''])('rejects status=%s with 400 naming status', async (v) => {
    const res = await get(`${RANGE}&status=${v}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues[0]?.path[0]).toBe('status');
  });

  it('logs the status filter before ms, and - without one', async () => {
    await get(`${RANGE}&status=triggered&status=resolved`);
    await get(RANGE);
    const calls = (console.log as ReturnType<typeof vi.spyOn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.startsWith('reports.incidents_csv '));
    expect(calls[0]).toMatch(/ severity=- include_loadtest=false status=triggered\|resolved tag=- ms=\d+$/);
    expect(calls[1]).toMatch(/ status=- tag=- ms=\d+$/);
  });

  describe('tag filter', () => {
    const addTag = (id: number, ...tags: string[]) => {
      for (const t of tags) db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)').run(id, t);
    };

    it('keeps incidents with any given tag, once each, ordered, ANDed with other filters', async () => {
      const a = addIncident(svcA, '2026-03-01T00:00:03Z', { severity: 'SEV1' });
      const b = addIncident(svcA, '2026-03-01T00:00:01Z');
      const c = addIncident(svcB, '2026-03-01T00:00:02Z', { status: 'resolved' });
      addIncident(svcA, '2026-03-01T00:00:00Z');
      addTag(a, 'database', 'cache');
      addTag(b, 'cache');
      addTag(c, 'database');
      expect(await idsOf(`${RANGE}&tag=database`)).toEqual([c, a]);
      expect(await idsOf(`${RANGE}&tag=database&tag=cache`)).toEqual([b, c, a]);
      expect(await idsOf(`${RANGE}&tag=database&tag=database`)).toEqual([c, a]);
      expect(await idsOf(`${RANGE}&tag=database&tag=cache&severity=SEV1`)).toEqual([a]);
      expect(await idsOf(`${RANGE}&tag=database&tag=cache&status=resolved`)).toEqual([c]);
      expect(await idsOf(`${RANGE}&tag=database&tag=cache&team=discovery`)).toEqual([c]);
    });

    it('returns only the header row for a well-formed tag nobody carries', async () => {
      addTag(addIncident(svcA, '2026-03-05T00:00:00Z'), 'cache');
      expect(await (await get(`${RANGE}&tag=nope`)).text()).toBe(`${HEADER}\r\n`);
    });

    it.each(['Database', '', 'a%20b', 'a'.repeat(41)])('rejects tag=%s with 400 naming tag', async (v) => {
      const res = await get(`${RANGE}&tag=${v}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await res.json()) as { issues: { path: unknown[] }[] };
      expect(body.issues[0]?.path[0]).toBe('tag');
    });

    it('logs the tag filter before ms, and - without one', async () => {
      await get(`${RANGE}&tag=a&tag=b`);
      await get(RANGE);
      const calls = (console.log as ReturnType<typeof vi.spyOn>).mock.calls
        .map((c: unknown[]) => String(c[0]))
        .filter((l: string) => l.startsWith('reports.incidents_csv '));
      expect(calls[0]).toMatch(/ tag=a\|b ms=\d+$/);
      expect(calls[1]).toMatch(/ tag=- ms=\d+$/);
    });
  });

  it('logs the severity filter', async () => {
    await get(`${RANGE}&severity=SEV1&severity=SEV2`);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('severity=SEV1|SEV2'));
  });

  it('logs one line ending in an integer ms', async () => {
    await get(RANGE);
    const calls = (console.log as ReturnType<typeof vi.spyOn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.startsWith('reports.incidents_csv '));
    expect(calls).toHaveLength(1);
    const match = / ms=(\d+)$/.exec(calls[0] as string);
    expect(match).not.toBeNull();
    expect(Number.isInteger(Number(match?.[1]))).toBe(true);
  });

  it('allows exactly 366 days and rejects 1 ms more', async () => {
    expect((await get('from=2026-01-01T00:00:00Z&to=2027-01-02T00:00:00Z')).status).toBe(200);
    const res = await get('from=2026-01-01T00:00:00Z&to=2027-01-02T00:00:00.001Z');
    expect(res.status).toBe(400);
  });

  it.each([
    ['missing from', 'to=2026-03-01T00:00:00Z', 'from'],
    ['missing to', 'from=2026-03-01T00:00:00Z', 'to'],
    ['invalid from', 'from=nope&to=2026-03-01T00:00:00Z', 'from'],
    ['no offset', 'from=2026-03-01T00:00:00&to=2026-03-02T00:00:00Z', 'from'],
    ['bare date to', 'from=2026-03-01T00:00:00Z&to=2026-03-02', 'to'],
    ['impossible date', 'from=2026-02-31T00:00:00Z&to=2026-03-02T00:00:00Z', 'from'],
    ['from after to', 'from=2026-03-02T00:00:00Z&to=2026-03-01T00:00:00Z', 'from'],
    ['too long', 'from=2020-01-01T00:00:00Z&to=2026-01-01T00:00:00Z', '366'],
    ['bad service_id', `${RANGE}&service_id=abc`, 'service_id'],
  ])('400 for %s', async (_n, qs, field) => {
    const res = await get(qs);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain(field);
  });
});
