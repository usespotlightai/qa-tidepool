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
  // severity_capped_from is creation-only; drop it so the row compares equal to GET.
  const { severity_capped_from: _capped, ...row } = (await res.json()) as IncidentRow & {
    severity_capped_from: string | null;
  };
  return row;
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
      responder: null,
    });
    expect(new Date(inc.created_at).toISOString()).toBe(inc.created_at);
    expect(new Date(inc.created_at).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('accepts a responder', async () => {
    expect((await create({ responder: 'sam' })).responder).toBe('sam');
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
    ['blank responder', { responder: '' }],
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
    expect(await res.json()).toEqual({
      error: 'invalid request',
      issues: [{ code: 'custom', path: ['service_id'], message: 'service 999 not found' }],
    });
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

  describe('responder filters', () => {
    const ids = async (query: string): Promise<number[]> => (await list(query)).map((i) => i.id);

    it('matches responder exactly, case-insensitively, trimmed; excludes unassigned', async () => {
      const a = await create({ title: 'a', responder: 'sam' });
      await create({ title: 'b', responder: 'sam2' });
      expect(await ids('?responder=SAM')).toEqual([a.id]);
      expect(await ids('?responder=%20sam%20')).toEqual([a.id]);
      expect(await ids('?responder=sa')).toEqual([]);
    });

    it('unassigned=true returns only NULL-responder rows and ANDs with other filters', async () => {
      const a = await create({ title: 'a', responder: 'sam' });
      const found = (await list('?unassigned=true')).map((i) => i.id);
      expect(found).not.toContain(a.id);
      for (const i of await list('?unassigned=true')) expect(i.responder).toBeNull();
      expect(await ids('?responder=sam&status=resolved')).toEqual([]);
      expect(await ids(`?responder=sam&service_id=${serviceId}&status=triggered`)).toEqual([a.id]);
      expect(await ids('?unassigned=true&status=resolved')).toEqual([]);
    });

    it('returns 400 for both together, unassigned=false, and blank responder', async () => {
      const both = await send('GET', '/incidents?responder=sam&unassigned=true');
      expect(both.status).toBe(400);
      expect(JSON.stringify(await both.json())).toMatch(/responder.*unassigned/);
      for (const q of ['?unassigned=false', '?responder=', '?responder=%20']) {
        expect((await send('GET', `/incidents${q}`)).status).toBe(400);
      }
    });
  });

  describe('owner filter', () => {
    const setOwner = async (id: number, email: string): Promise<void> => {
      const res = await send('PATCH', `/incidents/${id}/owner`, { name: 'Ada', email });
      expect(res.status).toBe(200);
    };
    const ids = async (query: string): Promise<number[]> =>
      (await list(query)).map((i) => i.id);

    it('matches by email, newest first, excluding unowned and other owners', async () => {
      const a = await create({ title: 'a' });
      const b = await create({ title: 'b' });
      const c = await create({ title: 'c' });
      await create({ title: 'unowned' });
      await setOwner(a.id, 'ada@example.com');
      await setOwner(b.id, 'bob@example.com');
      await setOwner(c.id, 'ada@example.com');
      expect(await ids('?owner=ada@example.com')).toEqual([c.id, a.id]);
      expect(await ids('?owner=bob@example.com')).toEqual([b.id]);
    });

    it('is case-insensitive and ignores surrounding whitespace', async () => {
      const a = await create();
      await setOwner(a.id, 'ada@example.com');
      expect(await ids('?owner=ADA@Example.com')).toEqual([a.id]);
      expect(await ids('?owner=%20ada@example.com%20')).toEqual([a.id]);
    });

    it('returns [] when nothing matches or only unowned incidents exist', async () => {
      await create();
      expect(await list('?owner=ada@example.com')).toEqual([]);
      const b = await create();
      await setOwner(b.id, 'ada@example.com');
      expect(await list('?owner=ad@example.com')).toEqual([]);
    });

    it.each(['?owner=', '?owner=%20%20'])('returns 400 for blank %s', async (query) => {
      expect((await send('GET', `/incidents${query}`)).status).toBe(400);
    });

    it('combines with status, severity and service_id', async () => {
      const other = (await (
        await send('POST', '/services', { name: 'search', owner_team: 'disco' })
      ).json()) as { id: number };
      const a = await create({ severity: 'SEV1' });
      const b = await create({ severity: 'SEV3' });
      const c = await create({ severity: 'SEV1', service_id: other.id });
      for (const i of [a, b, c]) await setOwner(i.id, 'ada@example.com');
      db.prepare("UPDATE incidents SET status = 'resolved' WHERE id = ?").run(b.id);

      expect(await ids('?owner=ada@example.com&severity=SEV1')).toEqual([c.id, a.id]);
      expect(await ids('?owner=ada@example.com&status=resolved')).toEqual([b.id]);
      expect(await ids(`?owner=ada@example.com&service_id=${other.id}`)).toEqual([c.id]);
      expect(await ids('?owner=ada@example.com&status=resolved&severity=SEV1')).toEqual([]);
    });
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
    expect(await res.json()).toEqual({ ...inc, postmortem_id: null });
  });

  it.each(['999', 'abc'])('returns 404 for %s', async (id) => {
    expect((await send('GET', `/incidents/${id}`)).status).toBe(404);
  });
});

describe('PATCH /incidents/:id', () => {
  it('updates each allowed field and leaves the rest', async () => {
    const inc = await create({ responder: 'sam' });
    let res = await send('PATCH', `/incidents/${inc.id}`, { title: 'new title' });
    expect(await res.json()).toEqual({ ...inc, title: 'new title' });

    res = await send('PATCH', `/incidents/${inc.id}`, { severity: 'SEV1' });
    expect(await res.json()).toEqual({ ...inc, title: 'new title', severity: 'SEV1' });

    res = await send('PATCH', `/incidents/${inc.id}`, { responder: 'alex' });
    expect(((await res.json()) as IncidentRow).responder).toBe('alex');

    res = await send('PATCH', `/incidents/${inc.id}`, { responder: null });
    expect(res.status).toBe(200);
    expect(((await res.json()) as IncidentRow).responder).toBeNull();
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
    expect(await get(inc.id)).toEqual(inc);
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

// GET /incidents/:id alone carries postmortem_id; drop it to compare with the other routes.
const withoutPostmortemId = (row: Record<string, unknown>) => {
  const { postmortem_id: _pm, ...rest } = row;
  return rest;
};
const get = async (id: number): Promise<IncidentRow> =>
  withoutPostmortemId((await (await send('GET', `/incidents/${id}`)).json()) as Record<string, unknown>) as unknown as IncidentRow;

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
