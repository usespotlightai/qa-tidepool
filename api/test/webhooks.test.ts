import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { TEST_KEY, testSecrets } from './secret-key.js';
import { openDb, type Db } from '../src/db.js';

type Sub = Record<string, unknown> & { id: number };

let app: Hono;
let db: Db;
let now: Date;
let svc: number;
let svc2: number;

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const valid = { url: 'https://example.com/hook', event_types: ['incident.created'] };
const create = async (extra: Record<string, unknown> = {}): Promise<Sub> =>
  (await (await call('POST', '/webhooks', { ...valid, ...extra })).json()) as Sub;

beforeEach(() => {
  now = new Date('2026-06-01T12:00:00.000Z');
  db = openDb(':memory:');
  app = createApp(db, { now: () => now, secretKey: TEST_KEY });
  const ins = db.prepare("INSERT INTO services (name, owner_team) VALUES (?, 'ops')");
  svc = Number(ins.run('api').lastInsertRowid);
  svc2 = Number(ins.run('web').lastInsertRowid);
});

describe('POST /webhooks', () => {
  it('creates with a generated secret, returned once', async () => {
    const res = await call('POST', '/webhooks', valid);
    expect(res.status).toBe(201);
    const body = (await res.json()) as Sub;
    expect(body.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(body).toMatchObject({
      url: valid.url,
      event_types: ['incident.created'],
      service_id: null,
      paused: false,
      description: '',
      secret_set: true,
      created_at: now.toISOString(),
    });
    const got = (await (await call('GET', `/webhooks/${body.id}`)).json()) as Sub;
    expect(got.secret).toBeUndefined();
    expect(got.secret_set).toBe(true);
    const stored = db.prepare('SELECT secret FROM webhook_subscriptions WHERE id = ?').get(body.id) as { secret: string };
    expect(testSecrets.decrypt(stored.secret)).toBe(body.secret);
    expect(stored.secret).toMatch(/^enc:v1:/);
  });

  it('keeps a supplied secret', async () => {
    const body = await create({ secret: 'a'.repeat(16), service_id: svc, description: 'd' });
    expect(body.secret).toBe('a'.repeat(16));
    expect(body.service_id).toBe(svc);
  });

  it('accepts a 256-character secret', async () => {
    const body = await create({ secret: 'a'.repeat(256) });
    expect(body.secret).toBe('a'.repeat(256));
  });

  it.each([
    ['bad url', { url: 'not a url' }, 'url'],
    ['non-http url', { url: 'ftp://example.com/x' }, 'url'],
    ['long url', { url: `https://example.com/${'a'.repeat(2000)}` }, 'url'],
    ['empty event types', { event_types: [] }, 'event_types'],
    ['unknown event type', { event_types: ['nope'] }, 'event_types'],
    ['webhook.ping type', { event_types: ['webhook.ping'] }, 'event_types'],
    ['short secret', { secret: 'short' }, 'secret'],
    ['long secret', { secret: 'a'.repeat(257) }, 'secret'],
    ['long description', { description: 'x'.repeat(201) }, 'description'],
    ['unknown service', { service_id: 9999 }, 'service_id'],
  ])('400 on %s, naming the field', async (_n, extra, field) => {
    const res = await call('POST', '/webhooks', { ...valid, ...extra });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues[0]?.path[0]).toBe(field);
  });

  it('400 on missing url', async () => {
    const res = await call('POST', '/webhooks', { event_types: ['budget.alert'] });
    expect(res.status).toBe(400);
  });

  it('trims description whitespace', async () => {
    const body = await create({ description: '  hi  ' });
    expect(body.description).toBe('hi');
  });

  it('trims spaces-only description to empty string', async () => {
    const body = await create({ description: '   ' });
    expect(body.description).toBe('');
  });

  it('allows 200 characters after trimming', async () => {
    const body = await create({ description: ' ' + 'x'.repeat(200) + ' ' });
    expect(body.description).toBe('x'.repeat(200));
  });

  it('shows trimmed description in GET', async () => {
    const created = await create({ description: '  test description  ' });
    const fetched = (await (await call('GET', `/webhooks/${created.id}`)).json()) as Sub;
    expect(fetched.description).toBe('test description');
  });
});

describe('GET /webhooks', () => {
  it('lists by id without secrets, with filters', async () => {
    const a = await create();
    const b = await create({ service_id: svc });
    const c = await create({ service_id: svc2 });
    await call('POST', `/webhooks/${c.id}/pause`);
    const list = async (q: string) =>
      ((await (await call('GET', `/webhooks${q}`)).json()) as Sub[]);
    const all = await list('');
    expect(all.map((s) => s.id)).toEqual([a.id, b.id, c.id]);
    expect(all.every((s) => s.secret === undefined && s.secret_set === true)).toBe(true);
    expect((await list(`?service_id=${svc}`)).map((s) => s.id)).toEqual([b.id]);
    expect((await list('?paused=true')).map((s) => s.id)).toEqual([c.id]);
    expect((await list('?paused=false')).map((s) => s.id)).toEqual([a.id, b.id]);
    expect((await call('GET', '/webhooks?paused=maybe')).status).toBe(400);
  });

  it('sends X-Total-Count equal to the matching subscriptions on a 200 only', async () => {
    await create();
    await create({ service_id: svc });
    const c = await create({ url: 'https://example.com/c', service_id: svc });
    await call('POST', `/webhooks/${c.id}/pause`);
    const count = async (q: string, n: string) => {
      const res = await call('GET', `/webhooks${q}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-total-count')).toBe(n);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(((await res.json()) as Sub[]).length).toBe(Number(n));
    };
    await count('', '3');
    await count(`?service_id=${svc}`, '2');
    await count('?paused=true', '1');
    await count('?paused=false', '2');
    await count(`?service_id=${svc}&paused=false`, '1');
    await count(`?service_id=${svc2}`, '0');
    expect((await call('GET', '/webhooks?paused=maybe')).headers.get('x-total-count')).toBeNull();
  });
});

describe('GET /webhooks?event_type=', () => {
  it('filters by event type, combined with other filters', async () => {
    const a = await create({ event_types: ['incident.escalated', 'budget.alert'] });
    const b = await create({ event_types: ['incident.created'], service_id: svc });
    const c = await create({ url: 'https://example.com/c', event_types: ['incident.escalated'], service_id: svc });
    await call('POST', `/webhooks/${c.id}/pause`);
    const list = async (q: string) =>
      ((await (await call('GET', `/webhooks${q}`)).json()) as Sub[]).map((s) => s.id);
    expect(await list('?event_type=incident.escalated')).toEqual([a.id, c.id]);
    expect(await list(`?event_type=incident.escalated&service_id=${svc}`)).toEqual([c.id]);
    expect(await list('?event_type=incident.escalated&paused=false')).toEqual([a.id]);
    expect(await list('?event_type=maintenance.started')).toEqual([]);
    expect(b.id).toBeGreaterThan(0);
    for (const q of ['nope', '', 'webhook.ping', 'budget.alert&event_type=incident.created']) {
      expect((await call('GET', `/webhooks?event_type=${q}`)).status).toBe(400);
    }
  });
});

describe('GET /webhooks?q=', () => {
  it('matches the description case-insensitively and counts matches', async () => {
    const a = await create({ description: 'Pager for Billing' });
    await create({ url: 'https://example.com/b', description: 'slack' });
    const c = await create({ url: 'https://example.com/c', description: 'billing audit', service_id: svc });
    const res = await call('GET', '/webhooks?q=%20BILLING%20');
    expect(((await res.json()) as Sub[]).map((s) => s.id)).toEqual([a.id, c.id]);
    expect(res.headers.get('X-Total-Count')).toBe('2');
    const both = await call('GET', `/webhooks?q=billing&service_id=${svc}`);
    expect(((await both.json()) as Sub[]).map((s) => s.id)).toEqual([c.id]);
    expect(both.headers.get('X-Total-Count')).toBe('1');
    const none = await call('GET', '/webhooks?q=zzz');
    expect(await none.json()).toEqual([]);
    expect(none.headers.get('X-Total-Count')).toBe('0');
  });

  it('rejects a blank or repeated q', async () => {
    for (const q of ['', '%20%20', 'a&q=b']) {
      const res = await call('GET', `/webhooks?q=${q}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('X-Total-Count')).toBeNull();
    }
  });
});

describe('PATCH /webhooks/:id', () => {
  it('edits fields without exposing the secret', async () => {
    const s = await create();
    now = new Date('2026-06-01T13:00:00.000Z');
    const res = await call('PATCH', `/webhooks/${s.id}`, {
      url: 'http://example.org/h',
      description: 'new',
      event_types: ['budget.alert', 'maintenance.started'],
      service_id: svc,
      paused: true,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sub;
    expect(body).toMatchObject({
      url: 'http://example.org/h',
      description: 'new',
      event_types: ['budget.alert', 'maintenance.started'],
      service_id: svc,
      paused: true,
      updated_at: now.toISOString(),
    });
    expect(body.secret).toBeUndefined();
    const cleared = (await (await call('PATCH', `/webhooks/${s.id}`, { service_id: null })).json()) as Sub;
    expect(cleared.service_id).toBeNull();
  });

  it('rotates the secret and returns it once', async () => {
    const s = await create();
    const body = (await (await call('PATCH', `/webhooks/${s.id}`, { secret: 'b'.repeat(20) })).json()) as Sub;
    expect(body.secret).toBe('b'.repeat(20));
    const row = db.prepare('SELECT secret FROM webhook_subscriptions WHERE id = ?').get(s.id) as { secret: string };
    expect(testSecrets.decrypt(row.secret)).toBe('b'.repeat(20));
    expect(((await (await call('GET', `/webhooks/${s.id}`)).json()) as Sub).secret).toBeUndefined();
  });

  it('refuses a 257-character secret and keeps the stored one; accepts 256', async () => {
    const s = await create({ secret: 'c'.repeat(20) });
    const res = await call('PATCH', `/webhooks/${s.id}`, { secret: 'a'.repeat(257) });
    expect(res.status).toBe(400);
    const issues = ((await res.json()) as { issues: { path: string[] }[] }).issues;
    expect(issues[0]?.path[0]).toBe('secret');
    const row = db.prepare('SELECT secret FROM webhook_subscriptions WHERE id = ?').get(s.id) as { secret: string };
    expect(testSecrets.decrypt(row.secret)).toBe('c'.repeat(20));
    expect((await call('PATCH', `/webhooks/${s.id}`, { secret: 'a'.repeat(256) })).status).toBe(200);
  });

  it.each<Record<string, unknown>>([
    {},
    { url: 'nope' },
    { event_types: [] },
    { secret: 'short' },
    { service_id: 9999 },
  ])('400 on %j', async (payload) => {
    const s = await create();
    expect((await call('PATCH', `/webhooks/${s.id}`, payload)).status).toBe(400);
  });

  it('trims description whitespace on PATCH', async () => {
    const s = await create({ description: 'old' });
    const body = (await (await call('PATCH', `/webhooks/${s.id}`, { description: '  new  ' })).json()) as Sub;
    expect(body.description).toBe('new');
  });

  it('clears description to empty string on PATCH with spaces-only', async () => {
    const s = await create({ description: 'old description' });
    const body = (await (await call('PATCH', `/webhooks/${s.id}`, { description: '   ' })).json()) as Sub;
    expect(body.description).toBe('');
  });

  it('shows trimmed description in GET after PATCH', async () => {
    const s = await create({ description: 'old' });
    await call('PATCH', `/webhooks/${s.id}`, { description: '  patched description  ' });
    const fetched = (await (await call('GET', `/webhooks/${s.id}`)).json()) as Sub;
    expect(fetched.description).toBe('patched description');
  });
});

describe('pause / resume', () => {
  it('is idempotent and returns the subscription', async () => {
    const s = await create();
    now = new Date('2026-06-01T13:00:00.000Z');
    const p1 = (await (await call('POST', `/webhooks/${s.id}/pause`)).json()) as Sub;
    expect(p1.paused).toBe(true);
    expect(p1.updated_at).toBe(now.toISOString());
    now = new Date('2026-06-01T14:00:00.000Z');
    const res = await call('POST', `/webhooks/${s.id}/pause`);
    expect(res.status).toBe(200);
    const p2 = (await res.json()) as Sub;
    expect(p2.paused).toBe(true);
    expect(p2.updated_at).toBe(p1.updated_at);
    const r1 = (await (await call('POST', `/webhooks/${s.id}/resume`)).json()) as Sub;
    expect(r1.paused).toBe(false);
    const r2 = await call('POST', `/webhooks/${s.id}/resume`);
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as Sub).paused).toBe(false);
    expect(r1.secret).toBeUndefined();
  });
});

describe('DELETE /webhooks/:id', () => {
  it('deletes with 204, then 404', async () => {
    const s = await create();
    const res = await call('DELETE', `/webhooks/${s.id}`);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await call('GET', `/webhooks/${s.id}`)).status).toBe(404);
    expect((await call('DELETE', `/webhooks/${s.id}`)).status).toBe(404);
  });
});

describe('404 messages', () => {
  it.each([
    ['GET', ''],
    ['PATCH', ''],
    ['DELETE', ''],
    ['POST', '/pause'],
    ['POST', '/resume'],
  ])('%s /webhooks/:id%s names the webhook', async (method, suffix) => {
    for (const id of ['9999', 'abc']) {
      const res = await call(method, `/webhooks/${id}${suffix}`, method === 'PATCH' ? { paused: true } : undefined);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe(`webhook ${id} not found`);
    }
  });
});

describe('service deletion', () => {
  it('cascades to scoped subscriptions only', async () => {
    const scoped = await create({ service_id: svc });
    const global = await create();
    db.prepare('DELETE FROM services WHERE id = ?').run(svc);
    expect((await call('GET', `/webhooks/${scoped.id}`)).status).toBe(404);
    expect((await call('GET', `/webhooks/${global.id}`)).status).toBe(200);
  });
});

describe('duplicate subscriptions', () => {
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM webhook_subscriptions').get() as { n: number }).n;

  it('POST of the same url and service is 409 with the existing id', async () => {
    const first = await create({ service_id: svc });
    const res = await call('POST', '/webhooks', { ...valid, service_id: svc });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'subscription already exists', id: first.id });
    expect(count()).toBe(1);
  });

  it('allows the same url for a different service or null versus a service', async () => {
    await create({ service_id: svc });
    expect((await call('POST', '/webhooks', { ...valid, service_id: svc2 })).status).toBe(201);
    expect((await call('POST', '/webhooks', valid)).status).toBe(201);
  });

  it('treats null and null as a duplicate', async () => {
    const first = await create();
    const res = await call('POST', '/webhooks', valid);
    expect(res.status).toBe(409);
    expect(((await res.json()) as Sub).id).toBe(first.id);
  });

  it('is 409, not 503, without a secret key', async () => {
    await create();
    const noKey = createApp(db, { now: () => now });
    const res = await noKey.request('/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(valid),
    });
    expect(res.status).toBe(409);
  });

  it('PATCH of url onto another row is 409 with that row id', async () => {
    const a = await create({ url: 'https://example.com/a' });
    const b = await create({ url: 'https://example.com/b' });
    const res = await call('PATCH', `/webhooks/${b.id}`, { url: 'https://example.com/a' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'subscription already exists', id: a.id });
    expect(((await (await call('GET', `/webhooks/${b.id}`)).json()) as Sub).url).toBe('https://example.com/b');
  });

  it('PATCH of service_id into a conflicting pair is 409', async () => {
    const a = await create({ service_id: svc });
    const b = await create();
    const res = await call('PATCH', `/webhooks/${b.id}`, { service_id: svc });
    expect(res.status).toBe(409);
    expect(((await res.json()) as Sub).id).toBe(a.id);
  });

  it('PATCH keeping its own url, or editing other fields, is 200', async () => {
    const a = await create({ service_id: svc });
    expect((await call('PATCH', `/webhooks/${a.id}`, { url: valid.url })).status).toBe(200);
    expect((await call('PATCH', `/webhooks/${a.id}`, { paused: true })).status).toBe(200);
    expect((await call('PATCH', `/webhooks/${a.id}`, { description: 'x' })).status).toBe(200);
  });

  it('an already duplicated pair can still be paused', async () => {
    const a = await create();
    const ts = now.toISOString();
    const id = Number(
      db
        .prepare(
          "INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, description, created_at, updated_at) VALUES (?, 'x', '[]', NULL, 0, '', ?, ?)",
        )
        .run(valid.url, ts, ts).lastInsertRowid,
    );
    expect(id).not.toBe(a.id);
    expect((await call('PATCH', `/webhooks/${id}`, { paused: true })).status).toBe(200);
  });
});
