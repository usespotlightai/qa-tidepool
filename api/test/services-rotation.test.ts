import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { loadServiceRotation } from '../src/service-rotations.js';

let app: Hono;
let db: Db;
let infoSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2025-03-12T10:00:00Z') });
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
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

const emailOfLength = (n: number) =>
  `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(n - 193)}`;

describe('PUT /services/:id/rotation length caps', () => {
  const put = (id: number, person: { name: string; email: string }) =>
    send('PUT', `/services/${id}/rotation`, { ...valid, people: [person] });

  it('accepts a 100-character name, also when padded', async () => {
    const id = await create();
    expect((await put(id, { name: 'n'.repeat(100), email: 'a@x.io' })).status).toBe(200);
    expect((await put(id, { name: `  ${'n'.repeat(100)}  `, email: 'a@x.io' })).status).toBe(200);
  });

  it('rejects a 101-character name and saves nothing', async () => {
    const id = await create();
    const res = await put(id, { name: 'n'.repeat(101), email: 'a@x.io' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[] }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['people', 0, 'name']);
    expect(loadServiceRotation(db, id)).toBeUndefined();
  });

  it('accepts a 254-character email, also when padded', async () => {
    const id = await create();
    const e = emailOfLength(254);
    expect(e).toHaveLength(254);
    expect((await put(id, { name: 'Ann', email: e })).status).toBe(200);
    expect((await put(id, { name: 'Ann', email: `  ${e}  ` })).status).toBe(200);
  });

  it('rejects a 255-character email', async () => {
    const id = await create();
    const res = await put(id, { name: 'Ann', email: emailOfLength(255) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: (string | number)[] }[] };
    expect(body.issues[0]?.path).toEqual(['people', 0, 'email']);
  });
});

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

  describe('logging', () => {
    const getRotationLogs = () =>
      infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('service.rotation.saved '));

    it('logs a successful PUT with 2 people', async () => {
      const id = await create();
      await send('PUT', `/services/${id}/rotation`, valid);
      const lines = getRotationLogs();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toBe(`service.rotation.saved id=${id} people=2`);
    });

    it('does not log for a 404', async () => {
      await send('PUT', `/services/99/rotation`, valid);
      const lines = getRotationLogs();
      expect(lines).toHaveLength(0);
    });

    it('does not log for a 400 validation error', async () => {
      const id = await create();
      await send('PUT', `/services/${id}/rotation`, { ...valid, people: [] });
      const lines = getRotationLogs();
      expect(lines).toHaveLength(0);
    });

    it('does not contain person names or emails in the log', async () => {
      const id = await create();
      await send('PUT', `/services/${id}/rotation`, valid);
      const lines = getRotationLogs();
      expect(lines[0]).not.toContain('Ann');
      expect(lines[0]).not.toContain('Bob');
      expect(lines[0]).not.toContain('ann@x.io');
      expect(lines[0]).not.toContain('bob@x.io');
    });
  });
});

describe('DELETE /services/:id/rotation', () => {
  const deletedLogs = () =>
    infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('service.rotation.deleted'));

  it('removes the rotation and its people', async () => {
    const id = await create();
    await send('PUT', `/services/${id}/rotation`, valid);
    const res = await send('DELETE', `/services/${id}/rotation`);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await send('GET', `/services/${id}/rotation`)).status).toBe(404);
    expect(loadServiceRotation(db, id)).toBeUndefined();
    const left = db.prepare('SELECT COUNT(*) AS n FROM service_rotation_people WHERE service_id = ?').get(id) as { n: number };
    expect(left.n).toBe(0);
    expect(deletedLogs()).toEqual([`service.rotation.deleted id=${id}`]);
  });

  it('404s when there is no rotation, and on a second delete, without logging', async () => {
    const id = await create();
    let res = await send('DELETE', `/services/${id}/rotation`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `no rotation for service ${id}` });
    await send('PUT', `/services/${id}/rotation`, valid);
    await send('DELETE', `/services/${id}/rotation`);
    res = await send('DELETE', `/services/${id}/rotation`);
    expect(res.status).toBe(404);
    expect(deletedLogs()).toHaveLength(1);
  });

  it('404s for an unknown or non-numeric service', async () => {
    expect((await send('DELETE', '/services/999/rotation')).status).toBe(404);
    expect((await send('DELETE', '/services/abc/rotation')).status).toBe(404);
  });

  it("leaves another service's rotation intact", async () => {
    const a = await create();
    const r = await send('POST', '/services', { name: 'search', owner_team: 'core' });
    const b = ((await r.json()) as { id: number }).id;
    await send('PUT', `/services/${a}/rotation`, valid);
    await send('PUT', `/services/${b}/rotation`, valid);
    await send('DELETE', `/services/${a}/rotation`);
    expect(loadServiceRotation(db, b)?.people).toHaveLength(2);
  });

  it('falls back to the team rotation for new incidents', async () => {
    const id = await create();
    await send('POST', '/oncall/payments/rotation', { people: ['teamA', 'teamB'], rotation_start: '2025-03-10' });
    await send('PUT', `/services/${id}/rotation`, valid);
    const post = async () =>
      (await (await send('POST', '/incidents', { service_id: id, title: 'x', severity: 'SEV2' })).json()) as { responder: string | null };
    expect((await post()).responder).toBe('Bob');
    await send('DELETE', `/services/${id}/rotation`);
    expect((await post()).responder).toBe('teamA');
  });
});
