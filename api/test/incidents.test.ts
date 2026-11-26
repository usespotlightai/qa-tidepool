import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await res.json()) as { id: number }).id;
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (extra: Record<string, unknown> = {}): Promise<IncidentRow> => {
  const res = await send('POST', '/incidents', {
    service_id: serviceId,
    title: 'db down',
    severity: 'SEV2',
    ...extra,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as IncidentRow;
};

const list = async (query = ''): Promise<IncidentRow[]> => {
  const res = await send('GET', `/incidents${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as IncidentRow[];
};

describe('POST /incidents', () => {
  it('creates an incident with defaults', async () => {
    const before = Date.now();
    const inc = await create({ title: ' db down ' });
    expect(inc).toMatchObject({
      id: 1,
      service_id: serviceId,
      title: 'db down',
      severity: 'SEV2',
      status: 'triggered',
      acknowledged_at: null,
      resolved_at: null,
      assignee: null,
    });
    expect(new Date(inc.created_at).toISOString()).toBe(inc.created_at);
    expect(new Date(inc.created_at).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('accepts an assignee', async () => {
    expect((await create({ assignee: 'sam' })).assignee).toBe('sam');
  });

  it('ignores client-supplied status and timestamps', async () => {
    const inc = await create({ status: 'resolved', created_at: '2000-01-01T00:00:00.000Z' });
    expect(inc.status).toBe('triggered');
    expect(inc.created_at).not.toBe('2000-01-01T00:00:00.000Z');
  });

  it.each([
    ['invalid severity', { severity: 'SEV5' }],
    ['lowercase severity', { severity: 'sev1' }],
    ['missing severity', { severity: undefined }],
    ['missing title', { title: undefined }],
    ['blank title', { title: '  ' }],
    ['string service_id', { service_id: '1' }],
    ['missing service_id', { service_id: undefined }],
    ['blank assignee', { assignee: '' }],
  ])('returns 400 for %s', async (_label, patch) => {
    const res = await send('POST', '/incidents', {
      service_id: serviceId,
      title: 'x',
      severity: 'SEV1',
      ...patch,
    });
    expect(res.status).toBe(400);
  });

  // Decision: an unknown service_id is a 400 (the id is in the body, so a 404
  // would be confused with a missing incident).
  it('returns 400 for an unknown service', async () => {
    const res = await send('POST', '/incidents', {
      service_id: 999,
      title: 'x',
      severity: 'SEV1',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'unknown service_id' });
  });
});

describe('GET /incidents', () => {
  it('returns an empty list', async () => {
    expect(await list()).toEqual([]);
  });

  it('lists newest first', async () => {
    const a = await create({ title: 'a' });
    const b = await create({ title: 'b' });
    const c = await create({ title: 'c' });
    expect((await list()).map((i) => i.id)).toEqual([c.id, b.id, a.id]);
    db.prepare('UPDATE incidents SET created_at = ? WHERE id = ?').run(
      '2100-01-01T00:00:00.000Z',
      a.id,
    );
    expect((await list()).map((i) => i.id)).toEqual([a.id, c.id, b.id]);
  });

  describe('pagination', () => {
    const seed = (n: number) => {
      const stmt = db.prepare(
        "INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 't', 'SEV2', 'triggered', ?)",
      );
      for (let i = 0; i < n; i++) stmt.run(serviceId, new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString());
    };

    it('returns at most 50 by default, with the total in X-Total-Count', async () => {
      seed(60);
      const res = await send('GET', '/incidents');
      expect(((await res.json()) as unknown[]).length).toBe(50);
      expect(res.headers.get('X-Total-Count')).toBe('60');
    });

    it('slices in order without overlap', async () => {
      seed(5);
      const all = (await list()).map((i) => i.id);
      const p1 = (await list('?limit=2&offset=0')).map((i) => i.id);
      const p2 = (await list('?limit=2&offset=2')).map((i) => i.id);
      const p3 = (await list('?limit=2&offset=4')).map((i) => i.id);
      expect([...p1, ...p2, ...p3]).toEqual(all);
    });

    it('combines with filters and counts the filtered total', async () => {
      await create({ severity: 'SEV1' });
      const b = await create({ severity: 'SEV1' });
      await create({ severity: 'SEV3' });
      const res = await send('GET', '/incidents?severity=SEV1&limit=1');
      expect(((await res.json()) as IncidentRow[]).map((i) => i.id)).toEqual([b.id]);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });

    it('returns [] for an offset past the end', async () => {
      seed(3);
      expect(await list('?offset=10')).toEqual([]);
    });

    it('accepts limit=200 and rejects out-of-range values with 400', async () => {
      expect((await send('GET', '/incidents?limit=200')).status).toBe(200);
      for (const q of ['limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'offset=1.5']) {
        expect((await send('GET', `/incidents?${q}`)).status).toBe(400);
      }
    });
  });

  it('filters by service_id, status and severity', async () => {
    const other = (await (
      await send('POST', '/services', { name: 'search', owner_team: 'disco' })
    ).json()) as { id: number };
    const a = await create({ severity: 'SEV1' });
    const b = await create({ severity: 'SEV3', service_id: other.id });
    const c = await create({ severity: 'SEV1' });
    // Status cannot be changed through the API yet, so seed it directly.
    db.prepare("UPDATE incidents SET status = 'resolved' WHERE id = ?").run(c.id);

    expect((await list(`?service_id=${other.id}`)).map((i) => i.id)).toEqual([b.id]);
    expect((await list('?severity=SEV1')).map((i) => i.id)).toEqual([c.id, a.id]);
    expect((await list('?status=resolved')).map((i) => i.id)).toEqual([c.id]);
    expect((await list('?status=triggered&severity=SEV1')).map((i) => i.id)).toEqual([a.id]);
    expect(await list('?status=acknowledged')).toEqual([]);
  });

  it.each(['?severity=SEV9', '?status=open', '?service_id=abc'])(
    'returns 400 for invalid filter %s',
    async (query) => {
      expect((await send('GET', `/incidents${query}`)).status).toBe(400);
    },
  );
});

describe('GET /incidents/:id', () => {
  it('returns an incident', async () => {
    const inc = await create();
    const res = await send('GET', `/incidents/${inc.id}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(inc);
  });

  it.each(['999', 'abc'])('returns 404 for %s', async (id) => {
    expect((await send('GET', `/incidents/${id}`)).status).toBe(404);
  });
});

describe('PATCH /incidents/:id', () => {
  it('updates each allowed field and leaves the rest', async () => {
    const inc = await create({ assignee: 'sam' });
    let res = await send('PATCH', `/incidents/${inc.id}`, { title: 'new title' });
    expect(await res.json()).toEqual({ ...inc, title: 'new title' });

    res = await send('PATCH', `/incidents/${inc.id}`, { severity: 'SEV1' });
    expect(await res.json()).toEqual({ ...inc, title: 'new title', severity: 'SEV1' });

    res = await send('PATCH', `/incidents/${inc.id}`, { assignee: 'alex' });
    expect(((await res.json()) as IncidentRow).assignee).toBe('alex');

    res = await send('PATCH', `/incidents/${inc.id}`, { assignee: null });
    expect(res.status).toBe(200);
    expect(((await res.json()) as IncidentRow).assignee).toBeNull();
  });

  it.each([
    ['status', { status: 'resolved' }],
    ['acknowledged_at', { acknowledged_at: '2026-01-01T00:00:00.000Z' }],
    ['resolved_at', { resolved_at: '2026-01-01T00:00:00.000Z' }],
    ['created_at', { created_at: '2026-01-01T00:00:00.000Z' }],
    ['id', { id: 5 }],
    ['status with an allowed field', { title: 'ok', status: 'acknowledged' }],
  ])('rejects %s with 400', async (_label, body) => {
    const inc = await create();
    const res = await send('PATCH', `/incidents/${inc.id}`, body);
    expect(res.status).toBe(400);
    expect(await (await send('GET', `/incidents/${inc.id}`)).json()).toEqual(inc);
  });

  it.each([
    ['empty body', {}],
    ['invalid severity', { severity: 'SEV0' }],
    ['blank title', { title: ' ' }],
  ])('returns 400 for %s', async (_label, body) => {
    const inc = await create();
    expect((await send('PATCH', `/incidents/${inc.id}`, body)).status).toBe(400);
  });

  it('returns 404 for a missing incident', async () => {
    expect((await send('PATCH', '/incidents/999', { title: 'x' })).status).toBe(404);
  });
});

const get = async (id: number): Promise<IncidentRow> =>
  (await (await send('GET', `/incidents/${id}`)).json()) as IncidentRow;

const post = async (id: number, action: 'acknowledge' | 'resolve') => {
  const res = await send('POST', `/incidents/${id}/${action}`);
  return { res, body: (await res.json()) as IncidentRow & { error?: string } };
};

describe('incident transitions', () => {
  it('acknowledges a triggered incident', async () => {
    const inc = await create();
    const { res, body } = await post(inc.id, 'acknowledge');
    expect(res.status).toBe(200);
    expect(body.status).toBe('acknowledged');
    expect(new Date(body.acknowledged_at as string).toISOString()).toBe(body.acknowledged_at);
    expect(body.resolved_at).toBeNull();
    expect(await get(inc.id)).toEqual(body);
  });

  it('resolves an acknowledged incident and keeps acknowledged_at', async () => {
    const inc = await create();
    const acked = (await post(inc.id, 'acknowledge')).body;
    const { res, body } = await post(inc.id, 'resolve');
    expect(res.status).toBe(200);
    expect(body.status).toBe('resolved');
    expect(body.acknowledged_at).toBe(acked.acknowledged_at);
    expect(new Date(body.resolved_at as string).toISOString()).toBe(body.resolved_at);
    expect(await get(inc.id)).toEqual(body);
  });

  it('lets a SEV4 incident resolve straight from triggered', async () => {
    const inc = await create({ severity: 'SEV4' });
    const { res, body } = await post(inc.id, 'resolve');
    expect(res.status).toBe(200);
    expect(body.status).toBe('resolved');
    expect(body.acknowledged_at).toBeNull();
    expect(body.resolved_at).not.toBeNull();
  });

  it.each(['SEV1', 'SEV2', 'SEV3'])('rejects resolving a triggered %s with 409', async (sev) => {
    const inc = await create({ severity: sev });
    const { res, body } = await post(inc.id, 'resolve');
    expect(res.status).toBe(409);
    expect(typeof body.error).toBe('string');
    expect(await get(inc.id)).toEqual(inc);
  });

  it('rejects acknowledging an acknowledged incident with 409', async () => {
    const inc = await create();
    const acked = (await post(inc.id, 'acknowledge')).body;
    const { res, body } = await post(inc.id, 'acknowledge');
    expect(res.status).toBe(409);
    expect(typeof body.error).toBe('string');
    expect(await get(inc.id)).toEqual(acked);
  });

  it.each(['SEV2', 'SEV4'])('rejects any transition on a resolved %s with 409', async (sev) => {
    const inc = await create({ severity: sev });
    if (sev !== 'SEV4') await post(inc.id, 'acknowledge');
    const resolved = (await post(inc.id, 'resolve')).body;
    for (const action of ['acknowledge', 'resolve'] as const) {
      const { res, body } = await post(inc.id, action);
      expect(res.status).toBe(409);
      expect(typeof body.error).toBe('string');
    }
    expect(await get(inc.id)).toEqual(resolved);
  });

  it.each(['acknowledge', 'resolve'] as const)('returns 404 for unknown ids on %s', async (action) => {
    expect((await send('POST', `/incidents/999/${action}`)).status).toBe(404);
    expect((await send('POST', `/incidents/abc/${action}`)).status).toBe(404);
  });
});
