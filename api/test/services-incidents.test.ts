import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;
let other: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mkService = async (name: string): Promise<number> =>
  ((await (await send('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;

const mk = async (service_id: number, severity = 'SEV3'): Promise<number> =>
  ((await (await send('POST', '/incidents', { service_id, title: 'x', severity, responder: 'sam' })).json()) as { id: number }).id;

type Item = { id: number; status: string; tags: string[] };
const get = (qs = '', id: number | string = sid) => send('GET', `/services/${id}/incidents${qs}`);

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  sid = await mkService('checkout');
  other = await mkService('search');
});

describe('GET /services/:id/incidents', () => {
  it('returns all of the service incidents, newest first, excluding other services', async () => {
    const a = await mk(sid);
    await mk(other);
    const b = await mk(sid);
    const res = await get();
    expect(res.status).toBe(200);
    expect(((await res.json()) as Item[]).map((i) => i.id)).toEqual([b, a]);
  });

  it('filters by each status', async () => {
    const t = await mk(sid);
    const ack = await mk(sid);
    const res = await mk(sid);
    await send('POST', `/incidents/${ack}/acknowledge`);
    await send('POST', `/incidents/${res}/acknowledge`);
    await send('POST', `/incidents/${res}/resolve`);
    const ids = async (s: string) => ((await (await get(`?status=${s}`)).json()) as Item[]).map((i) => i.id);
    expect(await ids('triggered')).toEqual([t]);
    expect(await ids('acknowledged')).toEqual([ack]);
    expect(await ids('resolved')).toEqual([res]);
  });

  it('carries tags', async () => {
    const a = await mk(sid);
    await send('PUT', `/incidents/${a}/tags`, { tags: ['b', 'a'] });
    const rows = (await (await get()).json()) as Item[];
    expect(rows[0]?.tags).toEqual(['a', 'b']);
  });

  it.each(['?status=bogus', '?status=', '?status=TRIGGERED'])('%s is a 400 naming status', async (qs) => {
    const res = await get(qs);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('status');
  });

  it('404 names the service, before the query is validated', async () => {
    const res = await get('?status=bogus', 42);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'service 42 not found' });
    expect((await get('', 'abc')).status).toBe(404);
  });

  describe('?severity=', () => {
    const ids = async (qs: string) => ((await (await get(qs)).json()) as Item[]).map((i) => i.id);

    it('filters by one severity and by repeated severities (OR), excluding others', async () => {
      const s1 = await mk(sid, 'SEV1');
      const s2 = await mk(sid, 'SEV2');
      await mk(sid, 'SEV3');
      await mk(sid, 'SEV4');
      await mk(other, 'SEV1');
      expect(await ids('?severity=SEV1')).toEqual([s1]);
      expect(await ids('?severity=SEV1&severity=SEV2')).toEqual([s2, s1]);
    });

    it('does not duplicate rows for repeated values', async () => {
      const s1 = await mk(sid, 'SEV1');
      expect(await ids('?severity=SEV1&severity=SEV1')).toEqual([s1]);
    });

    it('ANDs with status', async () => {
      const a = await mk(sid, 'SEV1');
      const b = await mk(sid, 'SEV1');
      await mk(sid, 'SEV2');
      await send('POST', `/incidents/${b}/acknowledge`);
      expect(await ids('?severity=SEV1&status=triggered')).toEqual([a]);
      expect(await ids('?severity=SEV2&status=acknowledged')).toEqual([]);
    });

    it.each(['?severity=SEV9', '?severity=', '?severity=sev1', '?severity=SEV1&severity=bad'])(
      '%s is a 400 naming severity',
      async (qs) => {
        const res = await get(qs);
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).toContain('severity');
      },
    );

    it('404 comes before severity validation', async () => {
      expect((await get('?severity=SEV9', 42)).status).toBe(404);
    });
  });

  describe('?limit=', () => {
    it('keeps the newest N, with tags, and limit=100 equals no limit', async () => {
      const ids: number[] = [];
      for (let n = 0; n < 4; n++) ids.push(await mk(sid));
      const two = (await (await get('?limit=2')).json()) as Item[];
      expect(two.map((i) => i.id)).toEqual([ids[3], ids[2]]);
      expect(two[0]?.tags).toEqual([]);
      const all = await (await get()).json();
      expect(await (await get('?limit=100')).json()).toEqual(all);
    });

    it('applies after the status and severity filters; first limit wins', async () => {
      const a = await mk(sid, 'SEV1');
      const b = await mk(sid, 'SEV2');
      await mk(sid, 'SEV3');
      const res = (await (await get('?severity=SEV1&severity=SEV2&limit=1&limit=5')).json()) as Item[];
      expect(res.map((i) => i.id)).toEqual([b]);
      expect(a).toBeLessThan(b);
      const none = (await (await get('?status=resolved&limit=1')).json()) as Item[];
      expect(none).toEqual([]);
    });

    it.each(['0', '101', 'abc', '1.5', ''])('rejects limit=%s with a 400 naming limit', async (v) => {
      const res = await get(`?limit=${v}`);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('limit');
    });

    it('checks the service first', async () => {
      expect((await get('?limit=0', 9999)).status).toBe(404);
    });
  });

  describe('?offset=', () => {
    const ids = async (qs: string) => ((await (await get(qs)).json()) as Item[]).map((i) => i.id);

    it('offset=0 equals no offset', async () => {
      const a = await mk(sid);
      const b = await mk(sid);
      const c = await mk(sid);
      expect(await ids('?offset=0')).toEqual(await ids(''));
      expect(await ids('')).toEqual([c, b, a]);
    });

    it('skips the newest N after ordering', async () => {
      const a = await mk(sid);
      const b = await mk(sid);
      const c = await mk(sid);
      expect(await ids('?offset=1')).toEqual([b, a]);
      expect(await ids('?offset=2')).toEqual([a]);
    });

    it('applies after the status and severity filters', async () => {
      const s1a = await mk(sid, 'SEV1');
      const s1b = await mk(sid, 'SEV1');
      const s2 = await mk(sid, 'SEV2');
      expect(await ids('?severity=SEV1&offset=1')).toEqual([s1a]);
      expect(await ids('?severity=SEV1&severity=SEV2&offset=1')).toEqual([s1b, s1a]);
    });

    it('with limit gives a window', async () => {
      const a = await mk(sid);
      const b = await mk(sid);
      const c = await mk(sid);
      const d = await mk(sid);
      expect(await ids('?offset=1&limit=2')).toEqual([c, b]);
    });

    it('past the end gives an empty list', async () => {
      await mk(sid);
      await mk(sid);
      const res = await get('?offset=10000');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(res.headers.get('x-total-count')).toBe('2');
    });

    it('first offset wins when repeated', async () => {
      const a = await mk(sid);
      const b = await mk(sid);
      expect(await ids('?offset=1&offset=2')).toEqual(await ids('?offset=1'));
      expect(await ids('?offset=1&offset=2')).toEqual([a]);
    });

    it.each(['10001', '-1', 'abc', '1.5', ''])('rejects offset=%s with a 400 naming the bounds', async (v) => {
      const res = await get(`?offset=${v}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      const issue = body.issues.find((i) => i.path[0] === 'offset');
      expect(issue?.message).toContain('0');
      expect(issue?.message).toContain('10000');
    });

    it('404 comes before offset validation', async () => {
      expect((await get('?offset=10001', 9999)).status).toBe(404);
    });
  });

  describe('X-Total-Count', () => {
    it('counts only the service incidents, 0 when empty', async () => {
      expect((await get()).headers.get('x-total-count')).toBe('0');
      await mk(sid);
      await mk(sid);
      await mk(other);
      expect((await get()).headers.get('x-total-count')).toBe('2');
    });

    it('counts after status and severity filters', async () => {
      const a = await mk(sid, 'SEV1');
      await mk(sid, 'SEV2');
      await mk(sid, 'SEV3');
      expect((await send('POST', `/incidents/${a}/acknowledge`)).status).toBe(200);
      expect((await get('?severity=SEV1&severity=SEV2')).headers.get('x-total-count')).toBe('2');
      expect((await get('?status=triggered')).headers.get('x-total-count')).toBe('2');
    });

    it('counts before limit and offset', async () => {
      for (let i = 0; i < 5; i++) await mk(sid);
      const res = await get('?limit=2');
      expect(((await res.json()) as Item[]).length).toBe(2);
      expect(res.headers.get('x-total-count')).toBe('5');
      const offsetRes = await get('?offset=1&limit=2');
      expect(((await offsetRes.json()) as Item[]).length).toBe(2);
      expect(offsetRes.headers.get('x-total-count')).toBe('5');
    });

    it('is identical with and without offset', async () => {
      for (let i = 0; i < 3; i++) await mk(sid);
      const noOffset = (await get()).headers.get('x-total-count');
      const withOffset = (await get('?offset=1')).headers.get('x-total-count');
      expect(noOffset).toBe(withOffset);
    });

    it('is absent on 404 and 400', async () => {
      expect((await get('', 9999)).headers.get('x-total-count')).toBeNull();
      expect((await get('?status=bogus')).headers.get('x-total-count')).toBeNull();
    });
  });

  describe('Cache-Control', () => {
    it('is no-store on a 200, alongside X-Total-Count', async () => {
      await mk(sid);
      const res = await get();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-total-count')).toBe('1');
    });

    it.each(['?limit=0', '?status=bogus'])('is no-store on a validation 400 (%s)', async (qs) => {
      const res = await get(qs);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it.each([9999, 'abc'])('is no-store on a 404 (id %s)', async (id) => {
      const res = await get('', id);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    });
  });
});
