import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { loadChannelsForTeam } from '../src/notification-channels.js';
import { assertKeyForExistingWebhooks } from '../src/webhook-secrets.js';
import { TEST_KEY, testSecrets } from './secret-key.js';

type Ch = Record<string, unknown> & { id: number };

const SLACK = 'https://hooks.slack.com/services/T000/B000/XXXXsecretXXXX';
let app: Hono;
let db: Db;

const call = (method: string, path: string, body?: unknown, a: Hono = app) =>
  a.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const email = { kind: 'email', address: 'oncall@example.com' };
const slack = { kind: 'slack', webhook_url: SLACK, name: '#oncall' };

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  const ins = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  ins.run('api', 'platform');
  ins.run('web', 'growth team');
});

describe('POST /teams/:team/channels', () => {
  const raw = (path: string, headers: Record<string, string>) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(email) });

  it('answers 415 for text/plain and inserts nothing', async () => {
    const res = await raw('/teams/platform/channels', { 'content-type': 'text/plain' });
    expect(res.status).toBe(415);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('unsupported media type');
    expect(body.detail).toEqual(expect.any(String));
    expect(await (await call('GET', '/teams/platform/channels')).json()).toEqual([]);
  });

  it('answers 415 when Content-Type is missing', async () => {
    expect((await raw('/teams/platform/channels', {})).status).toBe(415);
  });

  it('accepts application/json with a charset parameter', async () => {
    const res = await raw('/teams/platform/channels', { 'content-type': 'application/json; charset=utf-8' });
    expect(res.status).toBe(201);
  });

  it('checks the media type before the team: text/plain to an unknown team is 415', async () => {
    expect((await raw('/teams/nope/channels', { 'content-type': 'text/plain' })).status).toBe(415);
  });

  it('creates an email channel', async () => {
    const res = await call('POST', '/teams/platform/channels', email);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: 1,
      team: 'platform',
      kind: 'email',
      name: '',
      address: 'oncall@example.com',
      created_at: '2026-06-01T12:00:00.000Z',
      updated_at: '2026-06-01T12:00:00.000Z',
    });
  });

  it('creates a slack channel without returning the URL, and stores it encrypted', async () => {
    const res = await call('POST', '/teams/platform/channels', slack);
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('hooks.slack.com');
    expect(text).not.toContain('secret');
    expect(JSON.parse(text)).toEqual({
      id: 1,
      team: 'platform',
      kind: 'slack',
      name: '#oncall',
      webhook_url_set: true,
      created_at: '2026-06-01T12:00:00.000Z',
      updated_at: '2026-06-01T12:00:00.000Z',
    });
    const stored = (db.prepare('SELECT webhook_url FROM notification_channels').get() as { webhook_url: string }).webhook_url;
    expect(stored).toMatch(/^enc:v1:/);
    expect(stored).not.toContain('hooks.slack.com');
    expect(testSecrets.decrypt(stored)).toBe(SLACK);
  });

  it('returns updated_at on get and list, and moves it on PATCH (email and slack)', async () => {
    const e = (await (await call('POST', '/teams/platform/channels', email)).json()) as Ch;
    const sl = (await (await call('POST', '/teams/platform/channels', { ...slack, name: '#other' })).json()) as Ch;
    const later = createApp(db, { now: () => new Date('2026-06-02T12:00:00.000Z'), secretKey: TEST_KEY });
    for (const ch of [e, sl]) {
      const got = (await (await call('GET', `/teams/platform/channels/${ch.id}`)).json()) as Ch;
      expect(got.updated_at).toBe('2026-06-01T12:00:00.000Z');
      const patched = await call('PATCH', `/teams/platform/channels/${ch.id}`, { name: `renamed ${ch.id}` }, later);
      expect(patched.status).toBe(200);
      const body = (await patched.json()) as Ch;
      expect(body.created_at).toBe('2026-06-01T12:00:00.000Z');
      expect(body.updated_at).toBe('2026-06-02T12:00:00.000Z');
    }
    const list = (await (await call('GET', '/teams/platform/channels')).json()) as Ch[];
    expect(list.map((c) => c.updated_at)).toEqual(['2026-06-02T12:00:00.000Z', '2026-06-02T12:00:00.000Z']);
  });

  describe('duplicate names', () => {
    const named = (name: string) => ({ ...email, name });
    it('rejects the same name with 409 and keeps one row', async () => {
      expect((await call('POST', '/teams/platform/channels', named('Ops'))).status).toBe(201);
      const res = await call('POST', '/teams/platform/channels', named('Ops'));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'channel name already in use' });
      expect(await (await call('GET', '/teams/platform/channels')).json()).toHaveLength(1);
    });
    it('ignores case and surrounding spaces', async () => {
      await call('POST', '/teams/platform/channels', named('Ops'));
      expect((await call('POST', '/teams/platform/channels', named(' ops '))).status).toBe(409);
    });
    it('allows the same name in another team', async () => {
      await call('POST', '/teams/platform/channels', named('Ops'));
      expect((await call('POST', '/teams/growth%20team/channels', named('Ops'))).status).toBe(201);
    });
    it('applies across kinds', async () => {
      await call('POST', '/teams/platform/channels', named('#oncall'));
      expect((await call('POST', '/teams/platform/channels', slack)).status).toBe(409);
    });
    it('exempts empty and omitted names', async () => {
      expect((await call('POST', '/teams/platform/channels', email)).status).toBe(201);
      expect((await call('POST', '/teams/platform/channels', email)).status).toBe(201);
    });
    it('trims the name on create', async () => {
      const res = await call('POST', '/teams/platform/channels', named('  ops  '));
      expect(res.status).toBe(201);
      expect(((await res.json()) as Ch).name).toBe('ops');
      expect(db.prepare('SELECT name FROM notification_channels').all()).toEqual([{ name: 'ops' }]);
      const sl = await call('POST', '/teams/platform/channels', { ...slack, name: '  #pager ' });
      expect(((await sl.json()) as Ch).name).toBe('#pager');
    });
    it('answers 400 for a blank name and inserts nothing', async () => {
      for (const n of ['', '   ', '\t\n']) {
        expect((await call('POST', '/teams/platform/channels', named(n))).status).toBe(400);
      }
      expect(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get()).toEqual({ n: 0 });
    });
    it('applies the max length after trimming', async () => {
      expect((await call('POST', '/teams/platform/channels', named(` ${'a'.repeat(64)} `))).status).toBe(201);
      expect((await call('POST', '/teams/platform/channels', named('a'.repeat(65)))).status).toBe(400);
    });
    it('still conflicts on a padded duplicate', async () => {
      await call('POST', '/teams/platform/channels', named('Ops'));
      expect((await call('POST', '/teams/platform/channels', named(' ops '))).status).toBe(409);
    });
    it('allows re-creating a name after delete', async () => {
      const first = (await (await call('POST', '/teams/platform/channels', named('Ops'))).json()) as Ch;
      await call('DELETE', `/teams/platform/channels/${first.id}`);
      expect((await call('POST', '/teams/platform/channels', named('Ops'))).status).toBe(201);
    });
    it('still 404s for an unknown team', async () => {
      expect((await call('POST', '/teams/nope/channels', named('Ops'))).status).toBe(404);
    });
    it('answers 409, not 503, for a slack duplicate without a secret key', async () => {
      await call('POST', '/teams/platform/channels', named('#oncall'));
      const noKey = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
      expect((await call('POST', '/teams/platform/channels', slack, noKey)).status).toBe(409);
    });
    describe('rename', () => {
      const mk = async (body: unknown) => (await (await call('POST', '/teams/platform/channels', body)).json()) as Ch;
      const rename = (id: number, body: unknown, team = 'platform', a: Hono = app) =>
        call('PATCH', `/teams/${team}/channels/${id}`, body, a);
      const nameOf = (id: number) =>
        (db.prepare('SELECT name FROM notification_channels WHERE id = ?').get(id) as { name: string }).name;

      it('answers 409 and leaves the name unchanged', async () => {
        await mk(named('Ops'));
        const b = await mk(named('Other'));
        const res = await rename(b.id, { name: 'Ops' });
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: 'channel name already in use' });
        expect(nameOf(b.id)).toBe('Other');
      });
      it('matches case and whitespace variants', async () => {
        await mk(named('Ops'));
        const b = await mk(named('Other'));
        expect((await rename(b.id, { name: ' ops ' })).status).toBe(409);
      });
      it('allows renaming to its own name or a case variant', async () => {
        const a = await mk(named('Ops'));
        expect((await rename(a.id, { name: 'Ops' })).status).toBe(200);
        expect((await rename(a.id, { name: 'OPS' })).status).toBe(200);
      });
      it('allows a name used in another team', async () => {
        await call('POST', '/teams/growth%20team/channels', named('Ops'));
        const b = await mk(named('Other'));
        expect((await rename(b.id, { name: 'Ops' })).status).toBe(200);
      });
      it('conflicts across kinds', async () => {
        await mk(named('#oncall'));
        const s = await mk({ ...slack, name: 'x' });
        expect((await rename(s.id, { name: '#oncall' })).status).toBe(409);
      });
      it('skips the check when name is omitted', async () => {
        await mk(named('Ops'));
        const b = await mk(named('Ops2'));
        db.prepare('UPDATE notification_channels SET name = ? WHERE id = ?').run('Ops', b.id);
        expect((await rename(b.id, { address: 'new@example.com' })).status).toBe(200);
      });
      it('answers 409, not 503, with a webhook_url and no secret key', async () => {
        await mk(named('#oncall'));
        const s = await mk({ ...slack, name: 'x' });
        const noKey = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
        expect((await rename(s.id, { name: '#oncall', webhook_url: SLACK }, 'platform', noKey)).status).toBe(409);
      });
      it('allows a freed name after delete', async () => {
        const a = await mk(named('Ops'));
        const b = await mk(named('Other'));
        await call('DELETE', `/teams/platform/channels/${a.id}`);
        expect((await rename(b.id, { name: 'Ops' })).status).toBe(200);
      });
    });
  });

  it('url-encoded team names work', async () => {
    const res = await call('POST', '/teams/growth%20team/channels', email);
    expect(res.status).toBe(201);
    expect(((await res.json()) as Ch).team).toBe('growth team');
    const list = (await (await call('GET', '/teams/growth%20team/channels')).json()) as Ch[];
    expect(list).toHaveLength(1);
  });

  it('404 for an unknown team, naming it', async () => {
    const res = await call('POST', '/teams/nope/channels', email);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'team nope not found' });
  });

  it.each([
    ['bad email', { kind: 'email', address: 'not-an-email' }, 'address'],
    ['long email', { kind: 'email', address: `${'a'.repeat(250)}@example.com` }, 'address'],
    ['long name', { ...email, name: 'x'.repeat(65) }, 'name'],
    ['unknown kind', { kind: 'sms' }, 'kind'],
    ['non-slack host', { kind: 'slack', webhook_url: 'https://example.com/services/T/B/x' }, 'webhook_url'],
    ['lookalike host', { kind: 'slack', webhook_url: 'https://hooks.slack.com.evil.io/services/T/B/x' }, 'webhook_url'],
    ['http url', { kind: 'slack', webhook_url: 'http://hooks.slack.com/services/T/B/x' }, 'webhook_url'],
    ['wrong path', { kind: 'slack', webhook_url: 'https://hooks.slack.com/other/T/B/x' }, 'webhook_url'],
    ['missing url', { kind: 'slack' }, 'webhook_url'],
    ['long url', { kind: 'slack', webhook_url: `https://hooks.slack.com/services/${'a'.repeat(2000)}` }, 'webhook_url'],
  ])('400 on %s, naming the field', async (_n, body, field) => {
    const res = await call('POST', '/teams/platform/channels', body);
    expect(res.status).toBe(400);
    const issues = ((await res.json()) as { issues: { path: string[] }[] }).issues;
    expect(issues.some((i) => i.path[0] === field)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get()).toEqual({ n: 0 });
  });

  it('accepts a name of exactly 64 characters', async () => {
    const name = 'x'.repeat(64);
    const res = await call('POST', '/teams/platform/channels', { ...email, name });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Ch).name).toBe(name);
  });

  it('400 on a 65 character name, naming the field and the limit', async () => {
    const res = await call('POST', '/teams/platform/channels', { ...email, name: 'x'.repeat(65) });
    expect(res.status).toBe(400);
    const issues = ((await res.json()) as { issues: { path: string[]; message: string }[] }).issues;
    const issue = issues.find((i) => i.path[0] === 'name');
    expect(issue?.message).toContain('64');
    expect(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get()).toEqual({ n: 0 });
  });

  it('returns the webhook missing-key response for slack without a key, stores nothing', async () => {
    const noKey = createApp(db);
    const res = await call('POST', '/teams/platform/channels', slack, noKey);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/TIDEPOOL_SECRET_KEY/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get()).toEqual({ n: 0 });
    expect((await call('POST', '/teams/platform/channels', email, noKey)).status).toBe(201);
  });
});

describe('GET, PATCH, DELETE', () => {
  describe('PATCH name', () => {
    const stored = () => (db.prepare('SELECT name FROM notification_channels WHERE id = 1').get() as { name: string }).name;
    beforeEach(async () => {
      await call('POST', '/teams/platform/channels', { ...email, name: 'orig' });
    });

    it('answers 400 for 65 characters and leaves the name', async () => {
      expect((await call('PATCH', '/teams/platform/channels/1', { name: 'x'.repeat(65) })).status).toBe(400);
      expect(stored()).toBe('orig');
    });

    it('accepts 64 characters, and trims before storing', async () => {
      expect((await call('PATCH', '/teams/platform/channels/1', { name: 'a'.repeat(64) })).status).toBe(200);
      const res = await call('PATCH', '/teams/platform/channels/1', { name: ` ${'b'.repeat(64)} ` });
      expect(res.status).toBe(200);
      expect(stored()).toBe('b'.repeat(64));
    });

    it('returns the trimmed name', async () => {
      const res = await call('PATCH', '/teams/platform/channels/1', { name: '  ops  ' });
      expect(((await res.json()) as Ch).name).toBe('ops');
    });

    it.each(['', '   ', '\t\n'])('answers 400 for blank name %j and leaves the name', async (name) => {
      expect((await call('PATCH', '/teams/platform/channels/1', { name })).status).toBe(400);
      expect(stored()).toBe('orig');
    });

    it('logs a rejected name without the value', async () => {
      const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      await call('PATCH', '/teams/platform/channels/1', { name: 'secret-'.repeat(20) });
      const lines = spy.mock.calls.map((a) => String(a[0]));
      spy.mockRestore();
      expect(lines).toContain('channels.patch_rejected reason=invalid_name team="platform"');
      expect(lines.join('\n')).not.toContain('secret-');
    });

    it('keeps a legacy long name when only the address changes', async () => {
      const legacy = ` ${'l'.repeat(80)} `;
      db.prepare('UPDATE notification_channels SET name = ? WHERE id = 1').run(legacy);
      const res = await call('PATCH', '/teams/platform/channels/1', { address: 'new@example.com' });
      expect(res.status).toBe(200);
      expect(stored()).toBe(legacy);
    });
  });

  it('lists ordered by id, empty for no channels', async () => {
    expect(await (await call('GET', '/teams/platform/channels')).json()).toEqual([]);
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    await call('POST', '/teams/growth%20team/channels', email);
    const list = (await (await call('GET', '/teams/platform/channels')).json()) as Ch[];
    expect(list.map((c) => c.id)).toEqual([1, 2]);
    expect(JSON.stringify(list)).not.toContain('hooks.slack.com');
  });

  it('filters the list by kind, ordered by id, per team', async () => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/growth%20team/channels', email);
    const ids = async (q: string) =>
      ((await (await call('GET', `/teams/platform/channels${q}`)).json()) as Ch[]).map((c) => c.id);
    expect(await ids('?kind=email')).toEqual([1, 3]);
    expect(await ids('?kind=slack')).toEqual([2]);
    expect(await ids('')).toEqual([1, 2, 3]);
    const res = await call('GET', '/teams/platform/channels?kind=slack');
    expect(JSON.stringify(await res.json())).not.toContain('hooks.slack.com');
    const unknown = await call('GET', '/teams/nope/channels?kind=email');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'team nope not found' });
  });

  it('lists [] for a known team with no channels', async () => {
    const res = await call('GET', '/teams/growth%20team/channels');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('404s an unknown team on list and HEAD, but 400 validation comes first', async () => {
    const res = await call('GET', '/teams/nope/channels');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'team nope not found' });
    expect((await call('HEAD', '/teams/nope/channels')).status).toBe(404);
    expect((await call('GET', '/teams/nope/channels?limit=0')).status).toBe(400);
  });

  it('400s on an unknown, empty, differently-cased or repeated kind', async () => {
    for (const q of ['?kind=sms', '?kind=', '?kind=Email', '?kind=email&kind=slack']) {
      const res = await call('GET', `/teams/platform/channels${q}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]!.path).toEqual(['kind']);
    }
  });

  it('caps the list with limit, after the kind filter', async () => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/growth%20team/channels', email);
    const ids = async (q: string) =>
      ((await (await call('GET', `/teams/platform/channels${q}`)).json()) as Ch[]).map((c) => c.id);
    expect(await ids('?limit=1')).toEqual([1]);
    expect(await ids('?limit=100')).toEqual([1, 2, 3]);
    expect(await ids('')).toEqual([1, 2, 3]);
    expect(await ids('?limit=1&kind=email')).toEqual([1]);
    expect(await ids('?limit=2&kind=email')).toEqual([1, 3]);
    const unknown = await call('GET', '/teams/nope/channels?limit=5');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'team nope not found' });
  });

  it('skips channels with offset, after the kind filter and before the limit', async () => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/growth%20team/channels', email);
    const ids = async (q: string) =>
      ((await (await call('GET', `/teams/platform/channels${q}`)).json()) as Ch[]).map((c) => c.id);
    expect(await ids('?offset=0')).toEqual(await ids(''));
    expect(await ids('?offset=1')).toEqual([2, 3]);
    expect(await ids('?offset=1&limit=1')).toEqual([2]);
    expect(await ids('?offset=1&kind=email')).toEqual([3]);
    expect(await ids('?offset=10000')).toEqual([]);
    for (const q of ['?offset=10001', '?offset=-1', '?offset=abc']) {
      const res = await call('GET', `/teams/platform/channels${q}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { message: string }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.message).toContain('0 and 10000');
    }
    const unknown = await call('GET', '/teams/nope/channels?offset=1');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'team nope not found' });
  });

  describe('order', () => {
    const setCreated = (id: number, ts: string) =>
      db.prepare('UPDATE notification_channels SET created_at = ? WHERE id = ?').run(ts, id);
    const ids = async (q: string) =>
      ((await (await call('GET', `/teams/platform/channels${q}`)).json()) as Ch[]).map((c) => c.id);
    beforeEach(async () => {
      for (const b of [email, slack, email, email]) await call('POST', '/teams/platform/channels', b);
      setCreated(1, '2026-06-01T12:00:00.000Z');
      setCreated(2, '2026-06-01T10:00:00.000Z');
      setCreated(3, '2026-06-01T11:00:00.000Z');
      setCreated(4, '2026-06-01T11:00:00.000Z');
    });

    it('defaults to id order', async () => {
      expect(await ids('')).toEqual([1, 2, 3, 4]);
    });

    it('sorts by created_at ascending, ties by id', async () => {
      expect(await ids('?order=asc')).toEqual([2, 3, 4, 1]);
    });

    it('sorts by created_at descending, ties by id descending', async () => {
      expect(await ids('?order=desc')).toEqual([1, 4, 3, 2]);
    });

    it('combines with kind, limit and offset', async () => {
      expect(await ids('?order=desc&kind=email')).toEqual([1, 4, 3]);
      expect(await ids('?order=desc&limit=1&offset=1')).toEqual([4]);
    });

    it('rejects other values with 400', async () => {
      for (const q of ['?order=up', '?order=ASC', '?order=', '?order=asc&order=desc']) {
        const res = await call('GET', `/teams/platform/channels${q}`);
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe('invalid request');
      }
      const res = await call('GET', '/teams/platform/channels?order=up');
      const body = (await res.json()) as { issues: { path: unknown[] }[] };
      expect(body.issues[0]?.path).toEqual(['order']);
    });
  });

  describe('since', () => {
    const setCreated = (id: number, ts: string) =>
      db.prepare('UPDATE notification_channels SET created_at = ? WHERE id = ?').run(ts, id);
    const ids = async (q: string, team = 'platform') =>
      ((await (await call('GET', `/teams/${team}/channels${q}`)).json()) as Ch[]).map((c) => c.id);
    beforeEach(async () => {
      for (const b of [email, slack, email, email]) await call('POST', '/teams/platform/channels', b);
      await call('POST', '/teams/growth%20team/channels', email); // id 5
      setCreated(1, '2026-06-01T09:59:59.999Z');
      setCreated(2, '2026-06-01T10:00:00.000Z');
      setCreated(3, '2026-06-01T11:00:00.000Z');
      setCreated(4, '2026-06-01T12:00:00.000Z');
      setCreated(5, '2026-06-01T12:00:00.000Z');
    });

    it('returns everything when omitted', async () => {
      expect(await ids('')).toEqual([1, 2, 3, 4]);
    });

    it('is inclusive at the boundary and excludes 1 ms earlier', async () => {
      expect(await ids('?since=2026-06-01T10:00:00.000Z')).toEqual([2, 3, 4]);
      expect(await ids('?since=2026-06-01T10:00:00Z')).toEqual([2, 3, 4]);
    });

    it('compares offset inputs chronologically', async () => {
      // 12:00+02:00 is 10:00Z
      expect(await ids('?since=2026-06-01T12:00:00%2B02:00')).toEqual([2, 3, 4]);
      expect(await ids('?since=2026-06-01T06:00:00-04:00')).toEqual([2, 3, 4]);
    });

    it('combines with kind and limit, and never leaks another team', async () => {
      expect(await ids('?since=2026-06-01T10:00:00Z&kind=email')).toEqual([3, 4]);
      expect(await ids('?since=2026-06-01T10:00:00Z&limit=2')).toEqual([2, 3]);
      expect(await ids('?since=2026-06-01T12:00:00Z', 'growth%20team')).toEqual([5]);
    });

    it('returns [] for a future since and 404 for an unknown team', async () => {
      expect(await ids('?since=2030-01-01T00:00:00Z')).toEqual([]);
      const res = await call('GET', '/teams/nope/channels?since=2026-06-01T00:00:00Z');
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'team nope not found' });
    });

    it('400s naming since on a non-ISO, offset-less, empty or repeated value', async () => {
      for (const q of ['?since=nope', '?since=2026-06-01', '?since=2026-06-01T10:00:00', '?since=', '?since=2026-06-01T10:00:00Z&since=2026-06-01T11:00:00Z']) {
        const res = await call('GET', `/teams/platform/channels${q}`);
        expect(res.status, q).toBe(400);
        const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
        expect(body.error).toBe('invalid request');
        expect(body.issues[0]!.path).toEqual(['since']);
      }
    });
  });

  it('400s naming the bounds on an out-of-range, non-integer or empty limit', async () => {
    for (const q of ['?limit=0', '?limit=101', '?limit=abc', '?limit=1.5', '?limit=']) {
      const res = await call('GET', `/teams/platform/channels${q}`);
      expect(res.status, q).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: unknown[]; message: string }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]!.path).toEqual(['limit']);
      expect(body.issues[0]!.message).toBe('limit must be an integer between 1 and 100');
    }
  });

  it('400s naming any repeated query parameter, known or not, and accepts single ones', async () => {
    for (const q of ['?kind=email', '?limit=1', '?offset=1', '?since=2026-06-01T00:00:00Z']) {
      expect((await call('GET', `/teams/platform/channels${q}`)).status, q).toBe(200);
    }
    const cases: [string, string][] = [
      ['?offset=1&offset=2', 'offset'],
      ['?limit=1&limit=2', 'limit'],
      ['?foo=1&foo=2', 'foo'],
      ['?kind=email&limit=1&limit=2', 'limit'],
      ['?limit=&limit=', 'limit'],
    ];
    for (const [q, name] of cases) {
      for (const team of ['platform', 'nope']) {
        const res = await call('GET', `/teams/${team}/channels${q}`);
        expect(res.status, q).toBe(400);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
        expect(body.error).toBe('invalid request');
        expect(body.issues[0]!.path).toEqual([name]);
      }
    }
  });

  it('gets one, 404 naming the id otherwise (also for another team)', async () => {
    await call('POST', '/teams/platform/channels', email);
    expect(((await (await call('GET', '/teams/platform/channels/1')).json()) as Ch).id).toBe(1);
    for (const [path] of [['/teams/platform/channels/99'], ['/teams/platform/channels/abc'], ['/teams/growth%20team/channels/1']]) {
      const id = path!.split('/').pop();
      for (const method of ['GET', 'PATCH', 'DELETE']) {
        const res = await call(method, path!, method === 'PATCH' ? { name: 'x' } : undefined);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: `channel ${id} not found` });
      }
    }
  });

  it('patches name and address of email, and the url of slack', async () => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    const e = await call('PATCH', '/teams/platform/channels/1', { name: 'pager', address: 'new@example.com' });
    expect(e.status).toBe(200);
    expect(await e.json()).toMatchObject({ id: 1, name: 'pager', address: 'new@example.com' });
    const newUrl = 'https://hooks.slack.com/services/T1/B1/other';
    const s = await call('PATCH', '/teams/platform/channels/2', { webhook_url: newUrl });
    expect(s.status).toBe(200);
    const text = await s.text();
    expect(text).not.toContain('hooks.slack.com');
    expect(JSON.parse(text)).toMatchObject({ kind: 'slack', name: '#oncall', webhook_url_set: true });
    const stored = (db.prepare('SELECT webhook_url FROM notification_channels WHERE id = 2').get() as { webhook_url: string }).webhook_url;
    expect(stored).toMatch(/^enc:v1:/);
    expect(testSecrets.decrypt(stored)).toBe(newUrl);
  });

  it.each([
    ['kind change', 1, { kind: 'slack' }, 'kind'],
    ['same kind', 1, { kind: 'email' }, 'kind'],
    ['empty body', 1, {}, undefined],
    ['bad address', 1, { address: 'nope' }, 'address'],
    ['webhook_url on email', 1, { webhook_url: SLACK }, 'webhook_url'],
    ['address on slack', 2, { address: 'a@example.com' }, 'address'],
    ['bad url', 2, { webhook_url: 'https://example.com/services/x' }, 'webhook_url'],
  ])('400 on patch: %s', async (_n, id, body, field) => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    const res = await call('PATCH', `/teams/platform/channels/${id}`, body);
    expect(res.status).toBe(400);
    if (field) {
      const issues = ((await res.json()) as { issues: { path: string[] }[] }).issues;
      expect(issues.some((i) => i.path[0] === field)).toBe(true);
    }
  });

  it('patching slack without a key is 503 and keeps the stored value', async () => {
    await call('POST', '/teams/platform/channels', slack);
    const before = db.prepare('SELECT webhook_url FROM notification_channels').get();
    const res = await call('PATCH', '/teams/platform/channels/1', { webhook_url: SLACK }, createApp(db));
    expect(res.status).toBe(503);
    expect(db.prepare('SELECT webhook_url FROM notification_channels').get()).toEqual(before);
  });

  it('deletes', async () => {
    await call('POST', '/teams/platform/channels', email);
    expect((await call('DELETE', '/teams/platform/channels/1')).status).toBe(204);
    expect((await call('GET', '/teams/platform/channels/1')).status).toBe(404);
  });
});

describe('store', () => {
  it('loadChannelsForTeam returns decrypted targets for that team only', async () => {
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    await call('POST', '/teams/growth%20team/channels', email);
    expect(loadChannelsForTeam(db, testSecrets, 'platform')).toEqual([
      { id: 1, team: 'platform', kind: 'email', name: '', address: 'oncall@example.com' },
      { id: 2, team: 'platform', kind: 'slack', name: '#oncall', webhook_url: SLACK },
    ]);
  });

  it('startup refuses with slack channels and no key, allows email only', async () => {
    await call('POST', '/teams/platform/channels', email);
    expect(() => assertKeyForExistingWebhooks(db, null)).not.toThrow();
    await call('POST', '/teams/platform/channels', slack);
    expect(() => assertKeyForExistingWebhooks(db, null)).toThrow(/Slack notification channels/);
    expect(() => assertKeyForExistingWebhooks(db, TEST_KEY)).not.toThrow();
  });

  it('schema is idempotent on an existing db', () => {
    db.prepare("INSERT INTO notification_channels (team, kind, created_at, updated_at) VALUES ('t', 'email', 'x', 'x')").run();
    expect(() => db.prepare("INSERT INTO notification_channels (team, kind, created_at, updated_at) VALUES ('t', 'sms', 'x', 'x')").run()).toThrow();
  });
});

describe('GET /teams/:team/channels ETag', () => {
  const list = (headers: Record<string, string> = {}, qs = '') =>
    app.request(`/teams/platform/channels${qs}`, { headers });

  it('sends a stable weak ETag on 200', async () => {
    await call('POST', '/teams/platform/channels', email);
    const a = await list();
    const b = await list();
    expect(a.status).toBe(200);
    expect(a.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(b.headers.get('etag')).toBe(a.headers.get('etag'));
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    await call('POST', '/teams/platform/channels', email);
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
  });

  it('answers 200 with the full body on mismatch', async () => {
    await call('POST', '/teams/platform/channels', email);
    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeTruthy();
    expect(((await res.json()) as Ch[]).length).toBe(1);
  });

  it('uses weak comparison, lists and *', async () => {
    const etag = (await list()).headers.get('etag') as string;
    for (const h of [etag.slice(2), `W/"x", ${etag}`, '*']) {
      expect((await list({ 'if-none-match': h })).status).toBe(304);
    }
  });

  it('changes after a create and per filter', async () => {
    const old = (await list()).headers.get('etag') as string;
    await call('POST', '/teams/platform/channels', email);
    await call('POST', '/teams/platform/channels', slack);
    const res = await list({ 'if-none-match': old });
    expect(res.status).toBe(200);
    const all = res.headers.get('etag');
    expect((await list({}, '?kind=slack')).headers.get('etag')).not.toBe(all);
  });

  it('keeps 400 for an invalid query, with no ETag', async () => {
    const res = await list({ 'if-none-match': '*' }, '?kind=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });
});
