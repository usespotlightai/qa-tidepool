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
    expect(await res.json()).toEqual([
      { ...a, open_incidents: 0 },
      { ...b, open_incidents: 0 },
    ]);
  });
});

describe('GET /services open_incidents', () => {
  const addIncident = async (
    service_id: number,
    action?: 'acknowledge' | 'resolve',
  ): Promise<void> => {
    const res = await send('POST', '/incidents', { service_id, title: 't', severity: 'SEV3' });
    expect(res.status).toBe(201);
    if (action) {
      const { id } = (await res.json()) as { id: number };
      const steps = action === 'resolve' ? ['acknowledge', 'resolve'] : ['acknowledge'];
      for (const step of steps) {
        expect((await send('POST', `/incidents/${id}/${step}`)).status).toBe(200);
      }
    }
  };
  const counts = async (): Promise<number[]> =>
    ((await (await send('GET', '/services')).json()) as { open_incidents: number }[]).map(
      (s) => s.open_incidents,
    );

  it('is 0 for a service with no incidents', async () => {
    await create();
    expect(await counts()).toEqual([0]);
  });

  it('counts only incidents that are not resolved', async () => {
    const s = await create();
    await addIncident(s.id);
    await addIncident(s.id, 'acknowledge');
    await addIncident(s.id, 'resolve');
    expect(await counts()).toEqual([2]);
  });

  it('is 0 when every incident is resolved', async () => {
    const s = await create();
    await addIncident(s.id, 'resolve');
    await addIncident(s.id, 'resolve');
    expect(await counts()).toEqual([0]);
  });

  it('keeps counts per service, ordered by id', async () => {
    const a = await create('a', 't1');
    const b = await create('b', 't2');
    await addIncident(b.id);
    await addIncident(b.id);
    await addIncident(a.id);
    expect(await counts()).toEqual([1, 2]);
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
