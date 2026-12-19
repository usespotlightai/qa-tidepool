import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

type Service = {
  id: number;
  name: string;
  owner_team: string;
  priority: number;
  escalation_timeout_minutes: number;
  slo_target: number;
  archived_at: string | null;
};

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (name = 'checkout', owner_team = 'payments'): Promise<Service> => {
  const res = await send('POST', '/services', { name, owner_team });
  return (await res.json()) as Service;
};

describe('POST /services', () => {
  it('creates a service', async () => {
    const res = await send('POST', '/services', { name: ' checkout ', owner_team: 'payments' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 1, name: 'checkout', owner_team: 'payments',
      priority: 3,
      escalation_timeout_minutes: 15,
      slo_target: 99.9,
      archived_at: null,
    });
  });

  it.each([1, 5])('creates a service with priority %i', async (priority) => {
    const res = await send('POST', '/services', { name: 'p', owner_team: 't', priority });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Service).priority).toBe(priority);
    const got = await send('GET', '/services/1');
    expect(((await got.json()) as Service).priority).toBe(priority);
  });

  it.each([1, 30, 1440])('creates a service with escalation_timeout_minutes %i', async (escalation_timeout_minutes) => {
    const res = await send('POST', '/services', { name: 'e', owner_team: 't', escalation_timeout_minutes });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Service).escalation_timeout_minutes).toBe(escalation_timeout_minutes);
    const got = await send('GET', '/services/1');
    expect(((await got.json()) as Service).escalation_timeout_minutes).toBe(escalation_timeout_minutes);
  });

  it('creates with both priority and escalation_timeout_minutes', async () => {
    const res = await send('POST', '/services', { name: 'e', owner_team: 't', priority: 2, escalation_timeout_minutes: 45 });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ priority: 2, escalation_timeout_minutes: 45 });
  });

  it.each([0, -1, -30, 1441, 1.5, '30', null])('rejects escalation_timeout_minutes %j and creates nothing', async (escalation_timeout_minutes) => {
    const res = await send('POST', '/services', { name: 'e', owner_team: 't', escalation_timeout_minutes });
    expect(res.status).toBe(400);
    expect(await (await send('GET', '/services')).json()).toEqual([]);
  });

  it.each([0, 6, 1.5, 'high', null])('rejects priority %j and creates nothing', async (priority) => {
    const res = await send('POST', '/services', { name: 'p', owner_team: 't', priority });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    const list = await send('GET', '/services');
    expect(await list.json()).toEqual([]);
  });

  it('sends Location with the 201 and the path resolves', async () => {
    const res = await send('POST', '/services', { name: 'a', owner_team: 't' });
    expect(res.headers.get('location')).toBe('/services/1');
    const res2 = await send('POST', '/services', { name: 'b', owner_team: 't' });
    expect(res2.headers.get('location')).toBe('/services/2');
    const got = await send('GET', res2.headers.get('location')!);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(await res2.json());
  });

  it('sends no Location on 409 or 400', async () => {
    await create('dup', 't');
    const conflict = await send('POST', '/services', { name: 'DUP', owner_team: 't' });
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('location')).toBeNull();
    const bad = await send('POST', '/services', { owner_team: 't' });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
  });

  it.each([
    ['missing name', { owner_team: 'a' }],
    ['empty name', { name: '', owner_team: 'a' }],
    ['whitespace name', { name: '   ', owner_team: 'a' }],
    ['missing owner_team', { name: 'a' }],
    ['empty owner_team', { name: 'a', owner_team: '' }],
    ['whitespace owner_team', { name: 'a', owner_team: ' ' }],
  ])('returns 400 for %s', async (_label, body) => {
    const res = await send('POST', '/services', body);
    expect(res.status).toBe(400);
  });

  it('returns 400 for a non-JSON body', async () => {
    const res = await app.request('/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /services', () => {
  it('returns the default priority 3 for each service', async () => {
    await create('a', 't1');
    await create('b', 't2');
    const list = (await (await send('GET', '/services')).json()) as Service[];
    expect(list.map((x) => x.priority)).toEqual([3, 3]);
  });

  it('returns the default escalation timeout 15 for each service', async () => {
    await create('a', 't1');
    await create('b', 't2');
    const list = (await (await send('GET', '/services')).json()) as Service[];
    expect(list.map((x) => x.escalation_timeout_minutes)).toEqual([15, 15]);
  });

  it('returns an empty list', async () => {
    const res = await send('GET', '/services');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('lists services ordered by id', async () => {
    const a = await create('a', 't1');
    const b = await create('b', 't2');
    const res = await send('GET', '/services');
    expect(await res.json()).toEqual([a, b]);
  });
});

describe('GET /services/:id', () => {
  it('returns the service', async () => {
    const s = await create();
    const res = await send('GET', `/services/${s.id}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(s);
    expect(s.escalation_timeout_minutes).toBe(15);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await send('GET', '/services/999');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'service 999 not found' });
  });

  it('returns 404 for a non-numeric id', async () => {
    const res = await send('GET', '/services/abc');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'service abc not found' });
  });
});

describe('PATCH /services/:id', () => {
  it('updates one field and leaves the other', async () => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { owner_team: 'infra' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...s, owner_team: 'infra' });
    expect(await (await send('GET', `/services/${s.id}`)).json()).toEqual({
      ...s,
      owner_team: 'infra',
    });
  });

  it('updates priority, persists it, and leaves other fields', async () => {
    const s = await create();
    for (const priority of [1, 5]) {
      const res = await send('PATCH', `/services/${s.id}`, { priority });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ...s, priority });
      expect(await (await send('GET', `/services/${s.id}`)).json()).toEqual({ ...s, priority });
      const list = (await (await send('GET', '/services')).json()) as Service[];
      expect(list[0]?.priority).toBe(priority);
    }
  });

  it.each([
    ['zero', 0],
    ['six', 6],
    ['float', 2.5],
    ['string', '3'],
    ['null', null],
    ['boolean', true],
  ])('returns 400 for priority %s', async (_label, priority) => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { priority });
    expect(res.status).toBe(400);
    expect(((await (await send('GET', `/services/${s.id}`)).json()) as Service).priority).toBe(3);
  });

  it('sets escalation_timeout_minutes alone, persists it, and leaves other fields', async () => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { escalation_timeout_minutes: 30 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...s, escalation_timeout_minutes: 30 });
    expect(await (await send('GET', `/services/${s.id}`)).json()).toEqual({
      ...s,
      escalation_timeout_minutes: 30,
    });
  });

  it('sets escalation_timeout_minutes together with other fields', async () => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, {
      name: 'renamed',
      priority: 1,
      escalation_timeout_minutes: 45,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...s,
      name: 'renamed',
      priority: 1,
      escalation_timeout_minutes: 45,
    });
  });

  it('leaves escalation_timeout_minutes unchanged when patching other fields', async () => {
    const s = await create();
    await send('PATCH', `/services/${s.id}`, { escalation_timeout_minutes: 30 });
    const res = await send('PATCH', `/services/${s.id}`, { name: 'x' });
    expect(((await res.json()) as Service).escalation_timeout_minutes).toBe(30);
  });

  it.each([1, 1440])('accepts escalation_timeout_minutes %i', async (n) => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { escalation_timeout_minutes: n });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Service).escalation_timeout_minutes).toBe(n);
  });

  it.each([0, 1441, 1.5, '10'])('returns 400 for escalation_timeout_minutes %j', async (v) => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { escalation_timeout_minutes: v });
    expect(res.status).toBe(400);
    expect(
      ((await (await send('GET', `/services/${s.id}`)).json()) as Service).escalation_timeout_minutes,
    ).toBe(15);
  });

  it('returns 404 for an unknown id with escalation_timeout_minutes', async () => {
    expect((await send('PATCH', '/services/999', { escalation_timeout_minutes: 20 })).status).toBe(404);
  });

  it('returns 404 for an unknown id', async () => {
    expect((await send('PATCH', '/services/999', { name: 'x' })).status).toBe(404);
  });

  it.each([
    ['empty object', {}],
    ['empty name', { name: '' }],
    ['empty owner_team', { owner_team: '  ' }],
  ])('returns 400 for %s', async (_label, body) => {
    const s = await create();
    expect((await send('PATCH', `/services/${s.id}`, body)).status).toBe(400);
  });
});

describe('name and owner_team length caps', () => {
  it('POST accepts the limits and trims before counting', async () => {
    const res = await send('POST', '/services', { name: `${'n'.repeat(100)}   `, owner_team: 't'.repeat(64) });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Service).name).toBe('n'.repeat(100));
  });

  it.each([
    ['name', { name: 'n'.repeat(101), owner_team: 't' }],
    ['owner_team', { name: 'n', owner_team: 't'.repeat(65) }],
  ])('POST returns 400 for over-length %s', async (_l, body) => {
    expect((await send('POST', '/services', body)).status).toBe(400);
    const list = (await (await send('GET', '/services')).json()) as Service[];
    expect(list).toHaveLength(0);
  });

  it('PATCH enforces the limits and leaves the row unchanged on 400', async () => {
    const s = await create();
    expect((await send('PATCH', `/services/${s.id}`, { name: 'n'.repeat(101) })).status).toBe(400);
    expect((await send('PATCH', `/services/${s.id}`, { owner_team: 't'.repeat(65) })).status).toBe(400);
    expect(await (await send('GET', `/services/${s.id}`)).json()).toMatchObject({ name: 'checkout', owner_team: 'payments' });
    expect((await send('PATCH', `/services/${s.id}`, { name: 'n'.repeat(100) })).status).toBe(200);
    expect((await send('PATCH', `/services/${s.id}`, { owner_team: 't'.repeat(64) })).status).toBe(200);
  });

  it('PATCH of another field keeps a legacy over-length name', async () => {
    const db = openDb(':memory:');
    const a = createApp(db);
    const long = 'x'.repeat(150);
    const info = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(long, 'payments');
    const res = await a.request(`/services/${Number(info.lastInsertRowid)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ priority: 2 }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Service).name).toBe(long);
  });
});

describe('DELETE /services/:id', () => {
  it('deletes the service', async () => {
    const s = await create();
    const res = await send('DELETE', `/services/${s.id}`);
    expect(res.status).toBe(204);
    expect((await send('GET', `/services/${s.id}`)).status).toBe(404);
  });

  it('returns 404 for an unknown id', async () => {
    expect((await send('DELETE', '/services/999')).status).toBe(404);
  });

  it('returns 409 when incidents reference the service', async () => {
    const s = await create();
    const inc = await send('POST', '/incidents', { service_id: s.id, title: 'down', severity: 'SEV2' });
    expect(inc.status).toBe(201);
    const res = await send('DELETE', `/services/${s.id}`);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toEqual({
      error: `service has incidents (1); archive it instead with POST /services/${s.id}/archive`,
      incident_count: 1,
      archive_url: `/services/${s.id}/archive`,
    });
    expect(body.error.startsWith('service has incidents')).toBe(true);
    expect((await send('GET', `/services/${s.id}`)).status).toBe(200);
  });

  it('409 counts every incident and the archive hint works', async () => {
    const s = await create();
    for (const title of ['a', 'b', 'c']) {
      expect((await send('POST', '/incidents', { service_id: s.id, title, severity: 'SEV3' })).status).toBe(201);
    }
    const res = await send('DELETE', `/services/${s.id}`);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.incident_count).toBe(3);
    expect((await send('POST', body.archive_url)).status).toBe(200);
  });

  it('still deletes a service without incidents when another has incidents', async () => {
    const a = await create('a', 't1');
    const b = await create('b', 't2');
    await send('POST', '/incidents', { service_id: a.id, title: 'down', severity: 'SEV2' });
    expect((await send('DELETE', `/services/${b.id}`)).status).toBe(204);
  });
});

describe('GET /services?sort=', () => {
  const names = async (path: string) =>
    ((await (await send('GET', path)).json()) as Service[]).map((x) => x.name);

  it('sorts by name case-insensitively', async () => {
    for (const n of ['beta', 'Alpha', 'alpha2', 'Zed']) await create(n, 't');
    expect(await names('/services?sort=name')).toEqual(['Alpha', 'alpha2', 'beta', 'Zed']);
  });

  it('keeps id order without the param', async () => {
    for (const n of ['beta', 'Alpha', 'Zed']) await create(n, 't');
    expect(await names('/services')).toEqual(['beta', 'Alpha', 'Zed']);
  });

  it('composes with team and archived filters', async () => {
    await create('b', 'x');
    await create('A', 'x');
    await create('c', 'y');
    const old = await create('B2', 'x');
    await send('POST', `/services/${old.id}/archive`);
    expect(await names('/services?sort=name&team=x')).toEqual(['A', 'b']);
    expect(await names('/services?sort=name&team=x&archived=true')).toEqual(['A', 'b', 'B2']);
  });

  it('rejects unknown and empty sort values', async () => {
    for (const q of ['bogus', '']) {
      const res = await send('GET', `/services?sort=${q}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'invalid request',
        issues: [{ code: 'custom', path: ['sort'], message: "sort must be 'name'" }],
      });
    }
  });
});

describe('GET /services?archived=', () => {
  afterEach(() => vi.restoreAllMocks());

  const names = async (path: string) =>
    ((await (await send('GET', path)).json()) as Service[]).map((x) => x.name);

  const ARCHIVED_ISSUE = { code: 'custom', path: ['archived'], message: "archived must be 'true' or 'false'" };

  it.each(['yes', '1', '0', 'True', 'TRUE', 'False', '', '%20true'])(
    'rejects archived=%s with the standard 400, no X-Total-Count and no ETag',
    async (v) => {
      await create('a', 't');
      const res = await send('GET', `/services?archived=${v}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      expect(res.headers.get('etag')).toBeNull();
      expect(await res.json()).toEqual({ error: 'invalid request', issues: [ARCHIVED_ISSUE] });
    },
  );

  it('logs a warning naming the param and value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await send('GET', '/services?archived=yes');
    await send('GET', `/services?archived=${'x'.repeat(100)}`);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      'services.invalid_query param=archived value="yes"',
      `services.invalid_query param=archived value="${'x'.repeat(31)}`,
    ]);
  });

  it('keeps true, false and absent working, alone and with team, q and sort', async () => {
    await create('pay-b', 'x');
    await create('Pay-a', 'x');
    await create('pay-c', 'y');
    const old = await create('pay-old', 'x');
    await send('POST', `/services/${old.id}/archive`);
    expect(await names('/services')).toEqual(['pay-b', 'Pay-a', 'pay-c']);
    expect(await names('/services?archived=false')).toEqual(['pay-b', 'Pay-a', 'pay-c']);
    expect(await names('/services?archived=true')).toEqual(['pay-b', 'Pay-a', 'pay-c', 'pay-old']);
    expect(await names('/services?archived=false&team=x&q=pay&sort=name')).toEqual(['Pay-a', 'pay-b']);
    expect(await names('/services?archived=true&team=x&q=pay&sort=name')).toEqual(['Pay-a', 'pay-b', 'pay-old']);
  });

  it('rejects a bad archived alongside a valid limit, and a bad limit still reports its own issue', async () => {
    const withLimit = await send('GET', '/services?archived=yes&limit=1');
    expect(withLimit.status).toBe(400);
    expect(await withLimit.json()).toEqual({ error: 'invalid request', issues: [ARCHIVED_ISSUE] });
    const badLimit = await send('GET', '/services?archived=true&limit=0');
    expect(badLimit.status).toBe(400);
    const body = (await badLimit.json()) as { issues: { path: string[] }[] };
    expect(body.issues.map((i) => i.path)).toEqual([['limit']]);
  });
});

describe('GET /services?q=', () => {
  const names = async (path: string) =>
    ((await (await send('GET', path)).json()) as Service[]).map((x) => x.name);

  it('matches a case-insensitive substring', async () => {
    for (const n of ['payments-api', 'Prepay', 'checkout']) await create(n, 't');
    expect(await names('/services?q=PAY')).toEqual(['payments-api', 'Prepay']);
  });

  it('combines with team, archived and sort', async () => {
    await create('pay-b', 'x');
    await create('Pay-a', 'x');
    await create('pay-c', 'y');
    const old = await create('pay-old', 'x');
    await send('POST', `/services/${old.id}/archive`);
    expect(await names('/services?q=pay&team=x')).toEqual(['pay-b', 'Pay-a']);
    expect(await names('/services?q=pay&team=x&archived=true')).toEqual(['pay-b', 'Pay-a', 'pay-old']);
    expect(await names('/services?q=pay&team=x&sort=name')).toEqual(['Pay-a', 'pay-b']);
  });

  it('treats % and _ literally', async () => {
    for (const n of ['a%b', 'a_b', 'plain']) await create(n, 't');
    expect(await names('/services?q=%25')).toEqual(['a%b']);
    expect(await names('/services?q=_')).toEqual(['a_b']);
  });

  it('trims q and ignores a blank one', async () => {
    for (const n of ['pay', 'other']) await create(n, 't');
    expect(await names('/services?q=%20pay%20')).toEqual(['pay']);
    expect(await names('/services?q=%20%20')).toEqual(['pay', 'other']);
    expect(await names('/services?q=')).toEqual(['pay', 'other']);
  });

  it('returns [] when nothing matches', async () => {
    await create('pay', 't');
    const res = await send('GET', '/services?q=zzz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });
});

describe('GET /services?team=', () => {
  it('lists only the services of that team', async () => {
    const { createApp } = await import('../src/app.js');
    const { openDb } = await import('../src/db.js');
    const app = createApp(openDb(':memory:'));
    const post = (name: string, owner_team: string) =>
      app.request('/services', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, owner_team }) });
    await post('a', 'payments');
    await post('b', 'search');
    const res = await app.request('/services?team=payments');
    const rows = (await res.json()) as { name: string }[];
    expect(rows.map((r) => r.name)).toEqual(['a']);
    const hostile = await app.request(`/services?team=${encodeURIComponent("x' OR '1'='1")}`);
    expect(await hostile.json()).toEqual([]);
    expect(((await (await app.request('/services?team=nobody')).json()) as unknown[]).length).toBe(0);
    expect(((await (await app.request('/services?team=')).json()) as unknown[]).length).toBe(2);
  });
});

describe('GET /services?owner_team=', () => {
  const list = async (qs: string) => (await app.request(`/services${qs}`)).json() as Promise<Service[]>;

  it('returns only that team, trimmed, case-sensitive', async () => {
    await create('checkout', 'payments');
    await create('search', 'discovery');
    expect((await list('?owner_team=payments')).map((s) => s.name)).toEqual(['checkout']);
    expect((await list('?owner_team=%20payments%20')).map((s) => s.name)).toEqual(['checkout']);
    expect(await list('?owner_team=Payments')).toEqual([]);
    expect(await list('?owner_team=nobody')).toEqual([]);
  });

  it('rejects empty or blank values with 400', async () => {
    for (const qs of ['?owner_team=', '?owner_team=%20%20']) {
      const res = await app.request(`/services${qs}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['owner_team']);
    }
  });

  it('combines with q, archived and team', async () => {
    await create('checkout', 'payments');
    const old = await create('checkin', 'payments');
    await create('search', 'discovery');
    await send('POST', `/services/${old.id}/archive`);
    expect((await list('?owner_team=payments&q=check')).map((s) => s.name)).toEqual(['checkout']);
    expect((await list('?owner_team=payments&archived=true')).map((s) => s.name)).toEqual(['checkout', 'checkin']);
    expect(await list('?owner_team=payments&team=discovery')).toEqual([]);
  });
});
