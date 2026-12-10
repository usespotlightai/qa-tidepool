import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let t: Date;

beforeEach(() => {
  t = new Date('2025-01-09T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async () => {
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  return ((await res.json()) as { id: number }).id;
};

const person = (n: string) => ({ name: n.toUpperCase(), email: `${n}@x.io` });
const rotation = (names: string[], extra: object = {}) => ({
  people: names.map(person),
  handover_weekday: 'monday',
  start_date: '2025-01-06',
  ...extra,
});

const at = async (id: number, iso: string) => {
  t = new Date(iso);
  const res = await send('GET', `/services/${id}/on-call`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const setup = async (names = ['a', 'b', 'c']) => {
  const id = await create();
  await send('PUT', `/services/${id}/rotation`, rotation(names));
  return id;
};

describe('GET /services/:id/on-call', () => {
  it('returns the current person mid-week', async () => {
    const id = await setup();
    expect(await at(id, '2025-01-09T12:00:00Z')).toEqual({
      status: 200,
      body: { service_id: id, person: person('a'), shift_start: '2025-01-06', shift_end: '2025-01-13' },
    });
  });

  it('hands over exactly at the boundary instant', async () => {
    const id = await setup();
    const before = await at(id, '2025-01-12T23:59:59.999Z');
    expect(before.body.person).toEqual(person('a'));
    const after = await at(id, '2025-01-13T00:00:00.000Z');
    expect(after.body).toMatchObject({ person: person('b'), shift_start: '2025-01-13', shift_end: '2025-01-20' });
  });

  it('wraps around after the last person', async () => {
    const id = await setup();
    expect((await at(id, '2025-01-20T00:00:00Z')).body.person).toEqual(person('c'));
    expect((await at(id, '2025-01-27T00:00:00Z')).body.person).toEqual(person('a'));
  });

  it('works for a single person', async () => {
    const id = await setup(['a']);
    expect((await at(id, '2025-02-12T00:00:00Z')).body).toMatchObject({
      person: person('a'),
      shift_start: '2025-02-10',
      shift_end: '2025-02-17',
    });
  });

  it('404s for unknown and non-numeric ids', async () => {
    for (const p of ['999', 'abc']) {
      const res = await send('GET', `/services/${p}/on-call`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: `service ${p} not found` });
    }
  });

  it('404s when the service has no rotation', async () => {
    const id = await create();
    expect(await at(id, '2025-01-09T12:00:00Z')).toEqual({
      status: 404,
      body: { error: `no rotation for service ${id}` },
    });
  });

  it('404s before the first shift', async () => {
    const id = await setup();
    expect(await at(id, '2025-01-05T12:00:00Z')).toEqual({
      status: 404,
      body: { error: 'rotation has not started' },
    });
  });

  it('reflects a changed rotation', async () => {
    const id = await setup();
    expect((await at(id, '2025-01-09T12:00:00Z')).body.person).toEqual(person('a'));
    await send('PUT', `/services/${id}/rotation`, rotation(['x', 'y'], { handover_weekday: 'thursday' }));
    expect((await at(id, '2025-01-09T12:00:00Z')).body).toMatchObject({
      person: person('y'),
      shift_start: '2025-01-09',
      shift_end: '2025-01-16',
    });
  });
});
