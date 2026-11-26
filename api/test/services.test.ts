import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

type Service = { id: number; name: string; owner_team: string };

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
    expect(await res.json()).toEqual({ id: 1, name: 'checkout', owner_team: 'payments' });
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
  });

  it('returns 404 for an unknown id', async () => {
    expect((await send('GET', '/services/999')).status).toBe(404);
  });

  it('returns 404 for a non-numeric id', async () => {
    expect((await send('GET', '/services/abc')).status).toBe(404);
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
    expect(await res.json()).toEqual({ error: 'service has incidents' });
    expect((await send('GET', `/services/${s.id}`)).status).toBe(200);
  });

  it('still deletes a service without incidents when another has incidents', async () => {
    const a = await create('a', 't1');
    const b = await create('b', 't2');
    await send('POST', '/incidents', { service_id: a.id, title: 'down', severity: 'SEV2' });
    expect((await send('DELETE', `/services/${b.id}`)).status).toBe(204);
  });
});

describe('GET /services/:id/incidents', () => {
  const addIncident = (service_id: number, title: string) =>
    send('POST', '/incidents', { service_id, title, severity: 'SEV2' });

  it('lists only that service\'s incidents, newest first', async () => {
    const a = await create('a');
    const b = await create('b');
    await addIncident(a.id, 'first');
    await addIncident(b.id, 'other');
    await addIncident(a.id, 'second');
    const res = await send('GET', `/services/${a.id}/incidents`);
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ title: string; service_id: number }>;
    expect(rows.map((r) => r.title)).toEqual(['second', 'first']);
    expect(rows.every((r) => r.service_id === a.id)).toBe(true);
  });

  it('returns [] for a service without incidents', async () => {
    const a = await create();
    const res = await send('GET', `/services/${a.id}/incidents`);
    expect(await res.json()).toEqual([]);
  });

  it('filters by status', async () => {
    const a = await create();
    await addIncident(a.id, 'one');
    await addIncident(a.id, 'two');
    await send('POST', '/incidents/1/acknowledge');
    const res = await send('GET', `/services/${a.id}/incidents?status=acknowledged`);
    const rows = (await res.json()) as Array<{ id: number }>;
    expect(rows.map((r) => r.id)).toEqual([1]);
  });

  it('returns 400 for an invalid status', async () => {
    const a = await create();
    expect((await send('GET', `/services/${a.id}/incidents?status=bogus`)).status).toBe(400);
  });

  it.each(['999', 'abc'])('returns 404 for unknown service %s', async (id) => {
    expect((await send('GET', `/services/${id}/incidents`)).status).toBe(404);
  });
});
