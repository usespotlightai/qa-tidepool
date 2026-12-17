import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import {
  addPublicUpdate,
  latestPublicStatus,
  listPublicUpdates,
  listPublicUpdatesFor,
  type PublicUpdateRow,
} from '../src/public-updates.js';

let app: Hono;
let db: Db;
let incidentId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const url = (id: number | string = incidentId) => `/incidents/${id}/public-updates`;

const makeIncident = async (): Promise<number> => {
  const i = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV2' });
  return ((await i.json()) as { id: number }).id;
};

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  incidentId = await makeIncident();
});

describe('public updates content type', () => {
  const post = (path: string, headers: Record<string, string>, body: string) =>
    app.request(path, { method: 'POST', headers, body });
  const valid = '{"status":"investigating","message":"looking"}';
  const count = async () => ((await (await send('GET', url())).json()) as unknown[]).length;

  it('answers 415 for text/plain and inserts nothing', async () => {
    const res = await post(url(), { 'content-type': 'text/plain' }, valid);
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect(await count()).toBe(0);
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await post(url(), {}, valid)).status).toBe(415);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await post(url(), { 'content-type': 'application/json' }, valid)).status).toBe(201);
    expect((await post(url(), { 'content-type': 'Application/JSON; charset=utf-8' }, valid)).status).toBe(201);
  });

  it('checks the incident first, then the body', async () => {
    expect((await post(url(9999), { 'content-type': 'text/plain' }, valid)).status).toBe(404);
    expect((await post(url(), { 'content-type': 'application/json' }, '{bad')).status).toBe(400);
  });
});

describe('public updates', () => {
  it('creates an update with a trimmed message', async () => {
    const res = await send('POST', url(), { status: 'investigating', message: '  looking  ' });
    expect(res.status).toBe(201);
    expect((await res.json()) as PublicUpdateRow).toMatchObject({
      incident_id: incidentId,
      status: 'investigating',
      message: 'looking',
    });
    expect(res.headers.get('location')).toBe(`/incidents/${incidentId}/public-updates`);
  });

  it('names the canonical id in Location, and sends none on an error', async () => {
    const res = await send('POST', url(`0${incidentId}`), { status: 'investigating', message: 'm' });
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/incidents/${incidentId}/public-updates`);
    const missing = await send('POST', url(9999), { status: 'investigating', message: 'm' });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('location')).toBeNull();
    const wrongType = await app.request(url(), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"status":"investigating","message":"m"}',
    });
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get('location')).toBeNull();
    const bad = await send('POST', url(), { status: 'nope', message: 'm' });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
  });

  it('lists newest first, and [] when empty', async () => {
    expect(await (await send('GET', url())).json()).toEqual([]);
    await send('POST', url(), { status: 'investigating', message: 'a' });
    await send('POST', url(), { status: 'identified', message: 'b' });
    const list = (await (await send('GET', url())).json()) as PublicUpdateRow[];
    expect(list.map((u) => u.message)).toEqual(['b', 'a']);
  });

  it('sets X-Total-Count to 0 on an empty list', async () => {
    const res = await send('GET', url());
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('sets X-Total-Count to the number of this incident\'s updates', async () => {
    const other = await makeIncident();
    await send('POST', url(other), { status: 'investigating', message: 'other' });
    for (const message of ['a', 'b', 'c']) await send('POST', url(), { status: 'investigating', message });
    const res = await send('GET', url());
    const list = (await res.json()) as PublicUpdateRow[];
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(list).toHaveLength(3);
  });

  it('sets no X-Total-Count on a 404', async () => {
    const res = await send('GET', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it.each(['investigating', 'identified', 'monitoring', 'resolved'])('accepts %s', async (status) => {
    expect((await send('POST', url(), { status, message: 'm' })).status).toBe(201);
  });

  it('accepts 280 chars, also after trimming', async () => {
    expect((await send('POST', url(), { status: 'resolved', message: 'a'.repeat(280) })).status).toBe(201);
    const padded = ` ${'a'.repeat(280)} `;
    expect((await send('POST', url(), { status: 'resolved', message: padded })).status).toBe(201);
  });

  it.each([
    ['bad status', { status: 'nope', message: 'm' }],
    ['missing message', { status: 'identified' }],
    ['missing status', { message: 'm' }],
    ['empty message', { status: 'identified', message: '' }],
    ['blank message', { status: 'identified', message: '   ' }],
    ['281 chars', { status: 'identified', message: 'a'.repeat(281) }],
    ['extra key', { status: 'identified', message: 'm', author: 'x' }],
  ])('rejects %s with 400', async (_name, body) => {
    const res = await send('POST', url(), body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await app.request(url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(res.status).toBe(400);
  });

  it.each(['POST', 'GET'])('%s returns 404 naming the incident', async (method) => {
    for (const id of ['9999', 'abc']) {
      const res = await send(method, url(id), method === 'POST' ? { status: 'identified', message: 'm' } : undefined);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: `incident ${id} not found` });
    }
  });

  it('scopes updates per incident', async () => {
    const other = await makeIncident();
    await send('POST', url(), { status: 'investigating', message: 'mine' });
    expect(await (await send('GET', url(other))).json()).toEqual([]);
  });

  it('resolving the incident adds no public update', async () => {
    await send('POST', `/incidents/${incidentId}/acknowledge`, {});
    await send('POST', `/incidents/${incidentId}/resolve`, {});
    expect(await (await send('GET', url())).json()).toEqual([]);
  });

  it('leaves the internal timeline unchanged', async () => {
    const before = await (await send('GET', `/incidents/${incidentId}/timeline`)).json();
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get() as { n: number }).n;
    const rows = count();
    await send('POST', url(), { status: 'investigating', message: 'a' });
    await send('POST', url(), { status: 'resolved', message: 'b' });
    await send('GET', url());
    expect(await (await send('GET', `/incidents/${incidentId}/timeline`)).json()).toEqual(before);
    expect(count()).toBe(rows);
  });
});

describe('GET public-updates query validation', () => {
  it('accepts a bare request', async () => {
    const id = await makeIncident();
    await send('POST', url(id), { status: 'investigating', message: 'a' });
    const res = await app.request(url(id));
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Total-Count')).toBe('1');
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it.each(['?foo=bar', '?foo=', '?foo=1&foo=2'])('rejects %s naming the key', async (q) => {
    const id = await makeIncident();
    const res = await app.request(url(id) + q);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain(q.slice(1).split(/[=&]/)[0]);
  });

  it('orders by created_at with ?order, desc by default, asc ties by id asc', async () => {
    const id = await makeIncident();
    addPublicUpdate(db, id, 'identified', 'mid', new Date('2026-01-02T00:00:00Z'));
    addPublicUpdate(db, id, 'investigating', 'old', new Date('2026-01-01T00:00:00Z'));
    addPublicUpdate(db, id, 'monitoring', 'new', new Date('2026-01-03T00:00:00Z'));
    addPublicUpdate(db, id, 'resolved', 'new-tie', new Date('2026-01-03T00:00:00Z'));
    const get = async (q: string) => {
      const res = await app.request(url(id) + q);
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Total-Count')).toBe('4');
      return { etag: res.headers.get('ETag'), msgs: ((await res.json()) as PublicUpdateRow[]).map((u) => u.message) };
    };
    const bare = await get('');
    const desc = await get('?order=desc');
    const asc = await get('?order=asc');
    expect(desc.msgs).toEqual(bare.msgs);
    expect(desc.msgs).toEqual(['new-tie', 'new', 'mid', 'old']);
    expect(asc.msgs).toEqual(['old', 'mid', 'new', 'new-tie']);
    expect(asc.etag).not.toBe(desc.etag);
  });

  it.each(['?order=up', '?order=', '?order=ASC', '?order=asc&order=desc'])('rejects %s', async (q) => {
    const id = await makeIncident();
    const res = await app.request(url(id) + q);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('order');
  });

  it('still names an unknown key next to order', async () => {
    const id = await makeIncident();
    const res = await app.request(url(id) + '?order=asc&foo=1');
    expect(res.status).toBe(400);
    expect(JSON.stringify(((await res.json()) as { issues: unknown }).issues)).toContain('foo');
  });

  describe('offset', () => {
    const seed = async (n: number) => {
      const id = await makeIncident();
      for (let i = 1; i <= n; i++) addPublicUpdate(db, id, 'monitoring', `u${i}`, new Date(2026, 0, 1, 0, i));
      return id;
    };
    const msgs = async (res: Response) => ((await res.json()) as PublicUpdateRow[]).map((u) => u.message);

    it('offset=0 matches no offset', async () => {
      const id = await seed(3);
      const a = await app.request(url(id));
      const b = await app.request(url(id) + '?offset=0');
      expect(await msgs(b)).toEqual(await msgs(a));
      expect(b.headers.get('X-Total-Count')).toBe('3');
    });

    it('offset=1 skips the newest, or the oldest with order=asc, and pages with limit', async () => {
      const id = await seed(3);
      expect(await msgs(await app.request(url(id) + '?offset=1'))).toEqual(['u2', 'u1']);
      expect(await msgs(await app.request(url(id) + '?offset=1&order=asc'))).toEqual(['u2', 'u3']);
      expect(await msgs(await app.request(url(id) + '?offset=1&limit=1'))).toEqual(['u2']);
    });

    it('offset=10000 returns an empty page with the full total', async () => {
      const id = await seed(3);
      const res = await app.request(url(id) + '?offset=10000');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe('3');
    });

    it('total reflects since and ignores offset', async () => {
      const id = await seed(3);
      const since = new Date(2026, 0, 1, 0, 2).toISOString();
      const res = await app.request(url(id) + `?offset=1&since=${encodeURIComponent(since)}`);
      expect(await msgs(res)).toEqual(['u2']);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });

    it.each(['?offset=10001', '?offset=-1', '?offset=abc', '?offset=', '?offset=1&offset=2'])(
      'rejects %s',
      async (q) => {
        const id = await makeIncident();
        const res = await app.request(url(id) + q);
        expect(res.status).toBe(400);
        const body = (await res.json()) as { error: string; issues: unknown };
        expect(body.error).toBe('invalid request');
        if (q === '?offset=10001') expect(JSON.stringify(body.issues)).toContain('0 and 10000');
      },
    );

    it('unknown incident with a bad offset is 404', async () => {
      expect((await app.request(url(9999) + '?offset=10001')).status).toBe(404);
    });

    it('logs offset on list and rejection', async () => {
      const id = await seed(3);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await app.request(url(id) + '?offset=1');
      await app.request(url(id) + '?offset=10001');
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain(`incident.public_updates_listed incident_id=${id} limit=- since=- offset=1 returned=2`);
      expect(lines).toContain(`incident.public_updates_rejected incident_id=${id} reason=invalid_query`);
      log.mockRestore();
    });
  });

  describe('limit', () => {
    const seed = async (n: number) => {
      const id = await makeIncident();
      for (let i = 1; i <= n; i++) addPublicUpdate(db, id, 'monitoring', `u${i}`, new Date(2026, 0, 1, 0, i));
      return id;
    };
    const msgs = async (res: Response) => ((await res.json()) as PublicUpdateRow[]).map((u) => u.message);

    it('limit=1 returns the newest and the full total', async () => {
      const id = await seed(3);
      const res = await app.request(url(id) + '?limit=1');
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Total-Count')).toBe('3');
      expect(await msgs(res)).toEqual(['u3']);
    });

    it('limit=1 with order=asc returns the oldest', async () => {
      const id = await seed(3);
      expect(await msgs(await app.request(url(id) + '?limit=1&order=asc'))).toEqual(['u1']);
    });

    it('limit=100 returns everything when fewer, and caps at 100 of 101', async () => {
      const few = await seed(3);
      expect(await msgs(await app.request(url(few) + '?limit=100'))).toEqual(['u3', 'u2', 'u1']);
      const many = await seed(101);
      const res = await app.request(url(many) + '?limit=100');
      expect(((await res.json()) as unknown[]).length).toBe(100);
      expect(res.headers.get('X-Total-Count')).toBe('101');
    });

    it.each(['?limit=0', '?limit=101', '?limit=abc', '?limit=', '?limit=1e1', '?limit=-1', '?limit=1&limit=2'])(
      'rejects %s naming the bounds',
      async (q) => {
        const id = await makeIncident();
        const res = await app.request(url(id) + q);
        expect(res.status).toBe(400);
        const body = (await res.json()) as { error: string; issues: unknown };
        expect(body.error).toBe('invalid request');
        expect(JSON.stringify(body.issues)).toContain('between 1 and 100');
      },
    );

    it('keeps 404 ahead of a bad limit', async () => {
      expect((await app.request(url(9999) + '?limit=0')).status).toBe(404);
    });
  });

  describe('since', () => {
    const seed = async () => {
      const id = await makeIncident();
      for (let i = 1; i <= 3; i++) addPublicUpdate(db, id, 'monitoring', `u${i}`, new Date(Date.UTC(2026, 0, 1, 0, i)));
      return id;
    };
    const msgs = async (res: Response) => ((await res.json()) as PublicUpdateRow[]).map((u) => u.message);

    it('is inclusive at the boundary and excludes earlier updates', async () => {
      const id = await seed();
      const res = await app.request(url(id) + '?since=2026-01-01T00:02:00Z');
      expect(res.status).toBe(200);
      expect(await msgs(res)).toEqual(['u3', 'u2']);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });

    it('returns [] with a zero total when nothing matches', async () => {
      const id = await seed();
      const res = await app.request(url(id) + '?since=2026-02-01T00:00:00Z');
      expect(await res.json()).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe('0');
    });

    it('accepts offsets and fractional seconds', async () => {
      const id = await seed();
      expect(await msgs(await app.request(url(id) + '?since=2026-01-01T02:02:00%2B02:00'))).toEqual(['u3', 'u2']);
      expect(await msgs(await app.request(url(id) + '?since=2026-01-01T00:02:00.001Z'))).toEqual(['u3']);
      expect(await msgs(await app.request(url(id) + '?since=2026-01-01T00:01:59.999Z'))).toEqual(['u3', 'u2']);
    });

    it('combines with order and limit; the total reflects the filter, not the limit', async () => {
      const id = await seed();
      const res = await app.request(url(id) + '?since=2026-01-01T00:02:00Z&order=asc&limit=1');
      expect(await msgs(res)).toEqual(['u2']);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });

    it.each([
      '?since=yesterday',
      '?since=',
      '?since=2026-12-01',
      '?since=2026-13-45T00:00:00Z',
      '?since=2026-01-01T00:00:00Z&since=2026-01-02T00:00:00Z',
    ])('rejects %s naming since', async (q) => {
      const id = await makeIncident();
      const res = await app.request(url(id) + q);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: unknown };
      expect(body.error).toBe('invalid request');
      expect(JSON.stringify(body.issues)).toContain('since');
    });

    it('keeps 404 ahead of a bad since', async () => {
      expect((await app.request(url(9999) + '?since=nope')).status).toBe(404);
    });

    it('varies the ETag by since and still answers 304', async () => {
      const id = await seed();
      const a = await app.request(url(id) + '?since=2026-01-01T00:02:00Z');
      const b = await app.request(url(id) + '?since=2026-01-01T00:03:00Z');
      const tag = a.headers.get('ETag');
      expect(tag).not.toBe(b.headers.get('ETag'));
      const again = await app.request(url(id) + '?since=2026-01-01T00:02:00Z', { headers: { 'If-None-Match': tag ?? '' } });
      expect(again.status).toBe(304);
    });
  });

  it('keeps 404 ahead of a bad order', async () => {
    expect((await app.request(url(9999) + '?order=bad')).status).toBe(404);
  });

  it('keeps 404 ahead of a bad query', async () => {
    const res = await app.request(url(9999) + '?foo=bar');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 9999 not found' });
  });
});

describe('public updates log line', () => {
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

  afterEach(() => {
    infoSpy.mockClear();
  });

  it('logs one info line with count=0 on an empty list', async () => {
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toContain(`incident.public_updates_list incident_id=${incidentId} count=0`);
  });

  it('logs one info line with count=2 when there are updates', async () => {
    await send('POST', url(), { status: 'investigating', message: 'a' });
    await send('POST', url(), { status: 'identified', message: 'b' });
    const res = await send('GET', url());
    expect(res.status).toBe(200);
    const list = (await res.json()) as PublicUpdateRow[];
    expect(list).toHaveLength(2);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toContain(`incident.public_updates_list incident_id=${incidentId} count=2`);
  });

  it('logs count=1 when limit=1 over 2 rows', async () => {
    await send('POST', url(), { status: 'investigating', message: 'a' });
    await send('POST', url(), { status: 'identified', message: 'b' });
    const res = await send('GET', url() + '?limit=1');
    expect(res.status).toBe(200);
    const list = (await res.json()) as PublicUpdateRow[];
    expect(list).toHaveLength(1);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toContain(`incident.public_updates_list incident_id=${incidentId} count=1`);
  });

  it('logs no line on a 404 for an unknown incident', async () => {
    const res = await send('GET', url(9999));
    expect(res.status).toBe(404);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(0);
  });

  it('logs no line on a 400 for a bad query', async () => {
    const res = await send('GET', url() + '?limit=0');
    expect(res.status).toBe(400);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(0);
  });

  it('logs no line on a 304 not-modified', async () => {
    await send('POST', url(), { status: 'investigating', message: 'a' });
    const first = await send('GET', url());
    expect(first.status).toBe(200);
    infoSpy.mockClear();
    const etag = first.headers.get('etag');
    const res = await app.request(url(), { headers: { 'if-none-match': etag ?? '' } });
    expect(res.status).toBe(304);
    const calls = infoSpy.mock.calls.filter((c) => String(c[0]).includes('incident.public_updates_list'));
    expect(calls).toHaveLength(0);
  });
});

describe('helpers and schema', () => {
  it('latestPublicStatus is null when empty, else the highest id even if created_at ties', () => {
    expect(latestPublicStatus(db, incidentId)).toBeNull();
    const at = new Date('2026-01-01T00:00:00Z');
    addPublicUpdate(db, incidentId, 'identified', 'a', at);
    addPublicUpdate(db, incidentId, 'investigating', 'b', at);
    expect(latestPublicStatus(db, incidentId)).toBe('investigating');
    expect(listPublicUpdates(db, incidentId).map((u) => u.message)).toEqual(['b', 'a']);
  });

  it('orders by created_at desc before id, and by id desc on ties', () => {
    addPublicUpdate(db, incidentId, 'identified', 'mid', new Date('2026-01-02T00:00:00Z'));
    addPublicUpdate(db, incidentId, 'investigating', 'old', new Date('2026-01-01T00:00:00Z'));
    addPublicUpdate(db, incidentId, 'monitoring', 'new', new Date('2026-01-03T00:00:00Z'));
    addPublicUpdate(db, incidentId, 'resolved', 'new-tie', new Date('2026-01-03T00:00:00Z'));
    expect(listPublicUpdates(db, incidentId).map((u) => u.message)).toEqual(['new-tie', 'new', 'mid', 'old']);
  });

  it("listPublicUpdates(db, id, 'asc') reverses the order", () => {
    addPublicUpdate(db, incidentId, 'identified', 'a', new Date('2026-01-02T00:00:00Z'));
    addPublicUpdate(db, incidentId, 'investigating', 'b', new Date('2026-01-01T00:00:00Z'));
    expect(listPublicUpdates(db, incidentId, 'asc').map((u) => u.message)).toEqual(['b', 'a']);
  });

  it('creates the table and index', () => {
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE name IN ('incident_updates', 'idx_incident_updates_incident')")
      .all() as { name: string }[];
    expect(names).toHaveLength(2);
  });
});

describe('listPublicUpdatesFor', () => {
  it('returns updates for several incidents in id order and [] for none', async () => {
    const other = await makeIncident();
    addPublicUpdate(db, incidentId, 'investigating', 'a');
    addPublicUpdate(db, other, 'identified', 'b');
    addPublicUpdate(db, incidentId, 'resolved', 'c');
    expect(listPublicUpdatesFor(db, [incidentId, other]).map((u) => u.message)).toEqual(['a', 'b', 'c']);
    expect(listPublicUpdatesFor(db, [])).toEqual([]);
  });
});

describe('public updates conditional GET', () => {
  const get = (inm?: string, id: number | string = incidentId) =>
    app.request(url(id), { headers: inm ? { 'if-none-match': inm } : {} });

  it('answers a matching If-None-Match with an empty 304', async () => {
    await send('POST', url(), { status: 'investigating', message: 'a' });
    const first = await get();
    const tag = first.headers.get('etag');
    expect(first.status).toBe(200);
    expect(tag).toMatch(/^W\/"/);
    const second = await get(tag ?? '');
    expect(second.status).toBe(304);
    expect(await second.text()).toBe('');
    expect(second.headers.get('etag')).toBe(tag);
  });

  it('returns the full list on a mismatch', async () => {
    await send('POST', url(), { status: 'investigating', message: 'a' });
    const res = await get('W/"nope"');
    expect(res.status).toBe(200);
    expect(((await res.json()) as PublicUpdateRow[]).map((u) => u.message)).toEqual(['a']);
  });

  it('changes the ETag after a new update', async () => {
    const tag = (await get()).headers.get('etag') ?? '';
    await send('POST', url(), { status: 'identified', message: 'b' });
    const res = await get(tag);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(tag);
  });

  it('gives an empty list a stable ETag', async () => {
    const tag = (await get()).headers.get('etag') ?? '';
    expect(tag).not.toBe('');
    expect((await get(tag)).status).toBe(304);
  });

  it('404s an unknown incident even with If-None-Match', async () => {
    const res = await get('*', 9999);
    expect(res.status).toBe(404);
    expect(res.headers.get('etag')).toBeNull();
  });
});

describe('GET public-updates Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request(url());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for an unknown incident', async () => {
    const res = await app.request(url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 400 for a bad query', async () => {
    const res = await app.request(`${url()}?bogus=1`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 304', async () => {
    const tag = (await app.request(url())).headers.get('etag') ?? '';
    const res = await app.request(url(), { headers: { 'if-none-match': tag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not leak onto other routes or the POST', async () => {
    const patch = await send('PATCH', `/incidents/${incidentId}`, { title: 'x' });
    expect(patch.status).toBe(200);
    expect(patch.headers.get('cache-control')).toBeNull();
    const post = await send('POST', url(), { status: 'investigating', message: 'a' });
    expect(post.status).toBe(201);
    expect(post.headers.get('cache-control')).toBeNull();
  });
});

describe('GET public-updates Vary', () => {
  const get = (path = url(), headers: Record<string, string> = {}) =>
    app.request(path, { method: 'GET', headers });

  it('sends Vary: Accept-Encoding on 200', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on 304', async () => {
    const etag = (await get()).headers.get('etag') as string;
    const res = await get(undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on a validation error', async () => {
    const res = await get(url() + '?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on an unknown incident', async () => {
    const res = await get(url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});
