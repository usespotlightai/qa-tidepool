import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { loadServiceRotation } from '../src/service-rotations.js';

let app: Hono;
let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2025-03-12T10:00:00Z') });
});

const send = (method: string, path: string, body?: unknown, raw?: string) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });

const create = async () => {
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  return ((await res.json()) as { id: number }).id;
};

const valid = {
  people: [
    { name: ' Ann ', email: ' ann@x.io ' },
    { name: 'Bob', email: 'bob@x.io' },
  ],
  handover_weekday: 'monday',
  start_date: '2025-01-06',
};

describe('PUT/GET /services/:id/rotation', () => {
  it('sets then reads back, keeping order and trimming', async () => {
    const id = await create();
    const put = await send('PUT', `/services/${id}/rotation`, valid);
    expect(put.status).toBe(200);
    const expected = {
      people: [
        { name: 'Ann', email: 'ann@x.io' },
        { name: 'Bob', email: 'bob@x.io' },
      ],
      handover_weekday: 'monday',
      start_date: '2025-01-06',
    };
    expect(await put.json()).toEqual(expected);
    const get = await send('GET', `/services/${id}/rotation`);
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual(expected);
  });

  it('replaces with a shorter list', async () => {
    const id = await create();
    await send('PUT', `/services/${id}/rotation`, valid);
    await send('PUT', `/services/${id}/rotation`, { ...valid, people: [{ name: 'Cy', email: 'cy@x.io' }] });
    const body = (await (await send('GET', `/services/${id}/rotation`)).json()) as { people: unknown[] };
    expect(body.people).toEqual([{ name: 'Cy', email: 'cy@x.io' }]);
  });

  it('defaults start_date to the injected clock', async () => {
    const id = await create();
    const res = await send('PUT', `/services/${id}/rotation`, { people: valid.people, handover_weekday: 'friday' });
    expect(((await res.json()) as { start_date: string }).start_date).toBe('2025-03-12');
  });

  it.each(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map((d, i) => [d, i] as const))(
    'stores %s as %i',
    async (day, n) => {
      const id = await create();
      const res = await send('PUT', `/services/${id}/rotation`, { ...valid, handover_weekday: day });
      expect(res.status).toBe(200);
      expect(loadServiceRotation(db, id)?.handover_weekday).toBe(n);
    },
  );

  const p = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `n${i}`, email: `e${i}@x.io` }));
  it.each([
    ['empty list', { ...valid, people: [] }],
    ['51 people', { ...valid, people: p(51) }],
    ['bad email', { ...valid, people: [{ name: 'A', email: 'nope' }] }],
    ['blank name', { ...valid, people: [{ name: '  ', email: 'a@x.io' }] }],
    ['duplicate email differing in case', { ...valid, people: [{ name: 'A', email: 'A@x.io' }, { name: 'B', email: 'a@x.io' }] }],
    ['bad weekday', { ...valid, handover_weekday: 'Monday' }],
    ['numeric weekday', { ...valid, handover_weekday: 1 }],
    ['impossible date', { ...valid, start_date: '2025-02-30' }],
    ['slash date', { ...valid, start_date: '2025/01/01' }],
    ['people not array', { ...valid, people: 'x' }],
    ['name a number', { ...valid, people: [{ name: 5, email: 'a@x.io' }] }],
  ])('returns 400 for %s', async (_l, body) => {
    const id = await create();
    const res = await send('PUT', `/services/${id}/rotation`, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    expect(loadServiceRotation(db, id)).toBeUndefined();
  });

  it('returns 400 for malformed JSON', async () => {
    const id = await create();
    const res = await send('PUT', `/services/${id}/rotation`, undefined, '{nope');
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown or non-numeric service', async () => {
    for (const path of ['/services/99/rotation', '/services/abc/rotation']) {
      for (const method of ['PUT', 'GET']) {
        const res = await send(method, path, method === 'PUT' ? valid : undefined);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: `service ${path.split('/')[2]} not found` });
      }
    }
  });

  it('returns 404 when the service has no rotation', async () => {
    const id = await create();
    const res = await send('GET', `/services/${id}/rotation`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `no rotation for service ${id}` });
  });
});
