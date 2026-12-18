import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addEscalation, type EscalationRow } from '../src/escalations.js';

let app: Hono;
let db: Db;
let incidentId: number;
let otherId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const url = (id: number | string = incidentId) => `/incidents/${id}/escalations`;
const input = (n: string) => ({ from_name: `from-${n}`, to_name: `to-${n}`, to_email: `${n}@example.com` });

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const serviceId = ((await s.json()) as { id: number }).id;
  const make = async () => {
    const i = await send('POST', '/incidents', { service_id: serviceId, title: 'x', severity: 'SEV2' });
    return ((await i.json()) as { id: number }).id;
  };
  incidentId = await make();
  otherId = await make();
});

describe('GET /incidents/:id/escalations', () => {
  it('returns an empty list when there are none', async () => {
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  describe('order', () => {
    const seed = () => {
      const t = new Date('2026-01-01T00:00:00Z');
      for (const n of ['a', 'b', 'c']) addEscalation(db, incidentId, input(n), t);
      addEscalation(db, otherId, input('z'), t);
    };
    const names = async (q: string) =>
      ((await (await send('GET', url() + q)).json()) as EscalationRow[]).map((e) => e.to_name);

    it('defaults to and accepts asc', async () => {
      seed();
      expect(await names('')).toEqual(['to-a', 'to-b', 'to-c']);
      expect(await names('?order=asc')).toEqual(['to-a', 'to-b', 'to-c']);
    });

    it('desc is newest first, same total, only this incident', async () => {
      seed();
      expect(await names('?order=desc')).toEqual(['to-c', 'to-b', 'to-a']);
      const asc = await send('GET', url() + '?order=asc');
      const desc = await send('GET', url() + '?order=desc');
      expect(desc.headers.get('x-total-count')).toBe('3');
      expect(asc.headers.get('x-total-count')).toBe('3');
    });

    it.each(['?order=', '?order=DESC', '?order=newest', '?order=asc&order=desc'])(
      '400 for %s, with the safety headers',
      async (q) => {
        seed();
        const res = await send('GET', url() + q);
        expect(res.status).toBe(400);
        const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
        expect(body.error).toBe('invalid request');
        expect(body.issues[0]?.path).toEqual(['order']);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('x-frame-options')).toBe('DENY');
      },
    );

    it('404 wins over a bad order', async () => {
      expect((await send('GET', url(9999) + '?order=x')).status).toBe(404);
      expect((await send('GET', url('abc') + '?order=x')).status).toBe(404);
    });
  });

  it('lists rows oldest first, including identical timestamps', async () => {
    const t = new Date('2026-01-01T00:00:00Z');
    addEscalation(db, incidentId, input('a'), t);
    addEscalation(db, incidentId, input('b'), t);
    addEscalation(db, incidentId, input('c'), new Date('2026-01-01T00:05:00Z'));
    const list = (await (await send('GET', url())).json()) as EscalationRow[];
    expect(list.map((e) => e.to_name)).toEqual(['to-a', 'to-b', 'to-c']);
    expect(Object.keys(list[0] as object)).toEqual([
      'id',
      'incident_id',
      'from_name',
      'to_name',
      'to_email',
      'created_at',
    ]);
    expect(list[0]).toMatchObject({
      incident_id: incidentId,
      from_name: 'from-a',
      to_email: 'a@example.com',
      created_at: '2026-01-01T00:00:00.000Z',
    });
  });

  it('returns 404 for unknown and non-numeric ids', async () => {
    for (const id of ['9999', 'abc', '0', '-1']) {
      const res = await send('GET', url(id));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: `incident ${id} not found` });
    }
  });

  it('only returns the requested incident rows', async () => {
    const t = new Date('2026-01-01T00:00:00Z');
    addEscalation(db, incidentId, input('a'), t);
    addEscalation(db, otherId, input('b'), t);
    const list = (await (await send('GET', url())).json()) as EscalationRow[];
    expect(list.map((e) => e.to_name)).toEqual(['to-a']);
    const other = (await (await send('GET', url(otherId))).json()) as EscalationRow[];
    expect(other.map((e) => e.to_name)).toEqual(['to-b']);
  });
});

describe('GET /incidents/:id/escalations Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404', async () => {
    const res = await send('GET', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not leak onto other incident routes', async () => {
    const res = await send('PATCH', `/incidents/${incidentId}`, { title: 'x' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});

describe('GET /incidents/:id/escalations nosniff', () => {
  it('sends nosniff on a 200', async () => {
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 404', async () => {
    const res = await send('GET', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a non-numeric id', async () => {
    const res = await send('GET', url('abc'));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('does not leak onto other incident routes', async () => {
    const res = await send('GET', `/incidents/${incidentId}`);
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});

describe('GET /incidents/:id/escalations X-Frame-Options', () => {
  it('sends DENY on a 200', async () => {
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sends DENY on a 404', async () => {
    const res = await send('GET', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sends DENY on a non-numeric id', async () => {
    const res = await send('GET', url('abc'));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('does not leak onto other incident routes', async () => {
    const res = await send('GET', `/incidents/${incidentId}`);
    expect(res.headers.get('x-frame-options')).toBeNull();
  });
});

describe('GET /incidents/:id/escalations X-Total-Count', () => {
  it('is 0 for an empty list', async () => {
    const res = await send('GET', url());
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('counts only the requested incident', async () => {
    const t = new Date('2026-01-01T00:00:00Z');
    for (const n of ['a', 'b', 'c']) addEscalation(db, incidentId, input(n), t);
    addEscalation(db, otherId, input('d'), t);
    const res = await send('GET', url());
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(((await res.json()) as unknown[]).length).toBe(3);
  });

  it('is absent on 404', async () => {
    for (const id of ['9999', 'abc']) {
      const res = await send('GET', url(id));
      expect(res.status).toBe(404);
      expect(res.headers.get('x-total-count')).toBeNull();
    }
  });
});
