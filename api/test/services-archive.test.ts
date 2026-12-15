import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type Service = { id: number; name: string; owner_team: string; archived_at: string | null };

let app: Hono;
let db: Db;
let clock: Date;

beforeEach(() => {
  db = openDb(':memory:');
  clock = new Date('2026-01-01T00:00:00.000Z');
  app = createApp(db, { now: () => clock });
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (name = 'checkout', owner_team = 'payments'): Promise<Service> =>
  (await (await send('POST', '/services', { name, owner_team })).json()) as Service;

const list = async (qs = ''): Promise<Service[]> =>
  (await (await send('GET', `/services${qs}`)).json()) as Service[];

const incidentBody = (service_id: number) => ({ service_id, title: 'down', severity: 'SEV3' });

describe('POST /services/:id/archive', () => {
  it('sets archived_at from the clock and hides the service from the list', async () => {
    const a = await create('a');
    await create('b');
    const res = await send('POST', `/services/${a.id}/archive`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Service).archived_at).toBe('2026-01-01T00:00:00.000Z');
    expect((await list()).map((s) => s.name)).toEqual(['b']);
  });

  it('shows archived and active services with ?archived=true only', async () => {
    const a = await create('a');
    await create('b');
    await send('POST', `/services/${a.id}/archive`);
    const all = await list('?archived=true');
    expect(all.map((s) => [s.name, s.archived_at])).toEqual([
      ['a', '2026-01-01T00:00:00.000Z'],
      ['b', null],
    ]);
    expect(await list('?archived=false')).toHaveLength(1);
    expect((await send('GET', '/services?archived=1')).status).toBe(400);
  });

  it('combines with ?team=', async () => {
    const a = await create('a', 'x');
    await create('b', 'x');
    await create('c', 'y');
    await send('POST', `/services/${a.id}/archive`);
    expect((await list('?team=x')).map((s) => s.name)).toEqual(['b']);
    expect((await list('?team=x&archived=true')).map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('is idempotent and keeps the first timestamp', async () => {
    const a = await create();
    await send('POST', `/services/${a.id}/archive`);
    clock = new Date('2026-02-01T00:00:00.000Z');
    const res = await send('POST', `/services/${a.id}/archive`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Service).archived_at).toBe('2026-01-01T00:00:00.000Z');
  });

  it.each(['/services/99/archive', '/services/abc/archive', '/services/99/unarchive', '/services/abc/unarchive'])(
    '404s on %s',
    async (path) => {
      expect((await send('POST', path)).status).toBe(404);
    },
  );
});

describe('POST /services/:id/unarchive', () => {
  it('clears archived_at, restores the listing, and is idempotent', async () => {
    const a = await create();
    await send('POST', `/services/${a.id}/archive`);
    const res = await send('POST', `/services/${a.id}/unarchive`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Service).archived_at).toBeNull();
    expect(await list()).toHaveLength(1);
    expect((await send('POST', `/services/${a.id}/unarchive`)).status).toBe(200);
  });
});

describe('archived services and incidents', () => {
  it('refuses new incidents with 409 and writes nothing, then allows them after unarchive', async () => {
    const a = await create();
    await send('POST', `/services/${a.id}/archive`);
    const res = await send('POST', '/incidents', incidentBody(a.id));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: `service ${a.id} is archived` });
    expect(db.prepare('SELECT COUNT(*) AS n FROM incidents').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get()).toEqual({ n: 0 });
    await send('POST', `/services/${a.id}/unarchive`);
    expect((await send('POST', '/incidents', incidentBody(a.id))).status).toBe(201);
  });

  it('still answers 400 for an unknown service', async () => {
    expect((await send('POST', '/incidents', incidentBody(999))).status).toBe(400);
  });

  it('keeps open incidents workable, the service readable, and delete blocked', async () => {
    const a = await create();
    const inc = (await (await send('POST', '/incidents', incidentBody(a.id))).json()) as { id: number };
    await send('POST', `/services/${a.id}/archive`);
    expect((await send('POST', `/incidents/${inc.id}/acknowledge`)).status).toBe(200);
    expect((await send('POST', `/incidents/${inc.id}/resolve`)).status).toBe(200);
    const got = (await (await send('GET', `/services/${a.id}`)).json()) as Service;
    expect(got.archived_at).toBe('2026-01-01T00:00:00.000Z');
    expect((await send('DELETE', `/services/${a.id}`)).status).toBe(409);
  });
});
