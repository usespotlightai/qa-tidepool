import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { currentOnCall, nextOnCall } from '../src/domain/oncall.js';

const rot = { people: ['a', 'b', 'c'], rotation_start: '2026-01-05' };
const at = (s: string) => new Date(s);

describe('currentOnCall', () => {
  it('first week is person 0', () => {
    expect(currentOnCall(rot, at('2026-01-05T00:00:00Z'))).toEqual({
      person: 'a',
      week_start: '2026-01-05',
      week_end: '2026-01-12',
    });
  });
  it('switches exactly on the boundary', () => {
    expect(currentOnCall(rot, at('2026-01-11T23:59:59.999Z'))?.person).toBe('a');
    expect(currentOnCall(rot, at('2026-01-12T00:00:00Z'))?.person).toBe('b');
  });
  it('wraps around', () => {
    expect(currentOnCall(rot, at('2026-01-26T12:00:00Z'))?.person).toBe('a');
    expect(currentOnCall(rot, at('2026-02-03T00:00:00Z'))?.person).toBe('b');
  });
  it('handles a single person', () => {
    expect(currentOnCall({ ...rot, people: ['x'] }, at('2026-06-01T00:00:00Z'))?.person).toBe('x');
  });
  it('returns null before start', () => {
    expect(currentOnCall(rot, at('2026-01-04T23:59:59Z'))).toBeNull();
  });
  it('crosses month and year ends', () => {
    const r = { people: ['a', 'b'], rotation_start: '2026-12-28' };
    expect(currentOnCall(r, at('2027-01-02T00:00:00Z'))).toEqual({
      person: 'a',
      week_start: '2026-12-28',
      week_end: '2027-01-04',
    });
    expect(currentOnCall(r, at('2027-01-04T00:00:00Z'))?.person).toBe('b');
  });
});

describe('nextOnCall', () => {
  it('returns the following person and shift', () => {
    expect(nextOnCall(rot, at('2026-01-06T00:00:00Z'))).toEqual({
      person: 'b',
      week_start: '2026-01-12',
      week_end: '2026-01-19',
    });
  });
  it('wraps from the last person to the first', () => {
    expect(nextOnCall(rot, at('2026-01-20T00:00:00Z'))?.person).toBe('a');
  });
  it('moves on exactly at the boundary', () => {
    expect(nextOnCall(rot, at('2026-01-11T23:59:59.999Z'))?.person).toBe('b');
    expect(nextOnCall(rot, at('2026-01-12T00:00:00Z'))?.person).toBe('c');
  });
  it('returns the same person for a single-person rotation', () => {
    expect(nextOnCall({ ...rot, people: ['x'] }, at('2026-01-06T00:00:00Z'))).toEqual({
      person: 'x',
      week_start: '2026-01-12',
      week_end: '2026-01-19',
    });
  });
  it('returns null before start', () => {
    expect(nextOnCall(rot, at('2026-01-04T00:00:00Z'))).toBeNull();
  });
});

let app: Hono;
let clock: Date;

beforeEach(() => {
  clock = at('2026-01-06T10:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
});

const send = (method: string, path: string, body?: unknown, raw?: string) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });

const seedTeam = (team: string) => send('POST', '/services', { name: `svc-${team}`, owner_team: team });

const setRotation = (team: string, people: string[], rotation_start = '2026-01-05') =>
  send('POST', `/oncall/${team}/rotation`, { people, rotation_start });

describe('DELETE /oncall/:team/rotation', () => {
  beforeEach(async () => {
    await seedTeam('pay');
    await seedTeam('web');
  });

  it('removes the rotation', async () => {
    await setRotation('pay', ['a', 'b']);
    const res = await send('DELETE', '/oncall/pay/rotation');
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await send('GET', '/oncall/pay')).status).toBe(404);
    expect((await send('GET', '/oncall/pay/next')).status).toBe(404);
    expect(await (await send('GET', '/oncall')).json()).toEqual([]);
  });
  it('404s when repeated or never set', async () => {
    await setRotation('pay', ['a']);
    await send('DELETE', '/oncall/pay/rotation');
    expect((await send('DELETE', '/oncall/pay/rotation')).status).toBe(404);
    expect((await send('DELETE', '/oncall/none/rotation')).status).toBe(404);
  });
  it('leaves other teams alone and allows re-setting', async () => {
    await setRotation('pay', ['a']);
    await setRotation('web', ['w']);
    await send('DELETE', '/oncall/pay/rotation');
    expect((await send('GET', '/oncall/web')).status).toBe(200);
    expect((await setRotation('pay', ['z'])).status).toBe(200);
    expect((await send('GET', '/oncall/pay')).status).toBe(200);
  });
});

describe('oncall endpoints', () => {
  beforeEach(async () => {
    await seedTeam('pay');
    await seedTeam('web');
  });

  it('404s for a team that owns no service and creates nothing', async () => {
    const res = await setRotation('ghost', ['a']);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'team ghost not found' });
    expect((await send('GET', '/oncall/ghost')).status).toBe(404);
  });

  it('400s an invalid body before checking the team', async () => {
    const res = await send('POST', '/oncall/ghost/rotation', { people: [], rotation_start: '2026-01-05' });
    expect(res.status).toBe(400);
  });

  it('accepts a 100-character name, also when padded with spaces, stored trimmed', async () => {
    const name = 'a'.repeat(100);
    expect((await setRotation('pay', [name])).status).toBe(200);
    const res = await setRotation('pay', [`  ${name}  `, 'b']);
    expect(res.status).toBe(200);
    expect((await res.json()).people).toEqual([name, 'b']);
  });
  it('400s a name over 100 characters, naming the item, and keeps the old rotation', async () => {
    await setRotation('pay', ['old']);
    const res = await setRotation('pay', ['ok', 'a'.repeat(101)]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('invalid request');
    expect(body.issues[0].path).toEqual(['people', 1]);
    expect((await (await send('GET', '/oncall/pay')).json()).person).toBe('old');
  });
  it('reports the length issue alongside a duplicate', async () => {
    const long = 'a'.repeat(101);
    const res = await setRotation('pay', [long, long]);
    expect(res.status).toBe(400);
    expect((await res.json()).issues.some((i: { path: unknown[] }) => i.path[1] === 0)).toBe(true);
  });
  it('keeps the existing rotation when a POST is 404', async () => {
    await setRotation('pay', ['a']);
    await setRotation('ghost', ['z']);
    expect(((await (await send('GET', '/oncall/pay')).json()) as { person: string }).person).toBe('a');
  });

  it('sets a rotation and reads the current on-call', async () => {
    const res = await setRotation('pay', ['a', ' b ']);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      team: 'pay',
      people: ['a', 'b'],
      rotation_start: '2026-01-05',
    });
    const got = await send('GET', '/oncall/pay');
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({
      team: 'pay',
      person: 'a',
      week_start: '2026-01-05',
      week_end: '2026-01-12',
    });
  });

  it('follows the clock', async () => {
    await setRotation('pay', ['a', 'b']);
    clock = at('2026-01-13T00:00:00Z');
    expect(((await (await send('GET', '/oncall/pay')).json()) as { person: string }).person).toBe('b');
  });

  it('replaces an existing rotation', async () => {
    await setRotation('pay', ['a', 'b']);
    await setRotation('pay', ['z']);
    const body = (await (await send('GET', '/oncall/pay')).json()) as { person: string };
    expect(body.person).toBe('z');
    clock = at('2026-01-13T00:00:00Z');
    expect(((await (await send('GET', '/oncall/pay')).json()) as { person: string }).person).toBe('z');
  });

  it('isolates teams', async () => {
    await setRotation('pay', ['a']);
    await setRotation('web', ['w']);
    expect(((await (await send('GET', '/oncall/web')).json()) as { person: string }).person).toBe('w');
  });

  it('404s without a rotation', async () => {
    const res = await send('GET', '/oncall/none');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no rotation for team: none' });
  });

  it('404 names the decoded team', async () => {
    const res = await send('GET', '/oncall/a%20b');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no rotation for team: a b' });
  });

  it('GET /next returns the next shift and follows the clock', async () => {
    await setRotation('pay', ['a', 'b']);
    const res = await send('GET', '/oncall/pay/next');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      team: 'pay',
      person: 'b',
      week_start: '2026-01-12',
      week_end: '2026-01-19',
    });
    clock = at('2026-01-12T00:00:00Z');
    expect(((await (await send('GET', '/oncall/pay/next')).json()) as { person: string }).person).toBe('a');
  });

  it('GET /next 404s for an unknown team', async () => {
    const res = await send('GET', '/oncall/none/next');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no rotation for team: none' });
  });

  it('GET /next 404 names the decoded team', async () => {
    const res = await send('GET', '/oncall/a%20b/next');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no rotation for team: a b' });
  });

  it('GET /next 404s before the rotation starts', async () => {
    await setRotation('pay', ['a'], '2026-02-02');
    const res = await send('GET', '/oncall/pay/next');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'rotation has not started' });
  });

  it('404s before the rotation starts', async () => {
    await setRotation('pay', ['a'], '2026-02-02');
    expect((await send('GET', '/oncall/pay')).status).toBe(404);
  });

  it.each([
    ['empty people', { people: [], rotation_start: '2026-01-05' }],
    ['missing people', { rotation_start: '2026-01-05' }],
    ['blank name', { people: ['a', '  '], rotation_start: '2026-01-05' }],
    ['51 people', { people: Array.from({ length: 51 }, (_, i) => `p${i}`), rotation_start: '2026-01-05' }],
    ['bad date format', { people: ['a'], rotation_start: '01/05/2026' }],
    ['impossible date', { people: ['a'], rotation_start: '2026-02-30' }],
  ])('400s on %s', async (_n, body) => {
    expect((await send('POST', '/oncall/pay/rotation', body)).status).toBe(400);
  });

  it.each([['alice', 'Alice'], ['alice', ' ALICE ']])('400s on duplicate people %j', async (a, b) => {
    await setRotation('pay', ['old1', 'old2']);
    const res = await setRotation('pay', [a, b]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues).toEqual([expect.objectContaining({ path: ['people'], message: 'duplicate person' })]);
    const got = (await (await send('GET', '/oncall/pay')).json()) as { person: string };
    expect(got.person).toBe('old1');
  });

  it('allows the same name on different teams', async () => {
    expect((await setRotation('pay', ['alice', 'bob'])).status).toBe(200);
    expect((await setRotation('web', ['alice'])).status).toBe(200);
  });

  it('accepts exactly 50 people', async () => {
    const people = Array.from({ length: 50 }, (_, i) => `p${i}`);
    expect((await setRotation('pay', people)).status).toBe(200);
    expect((await send('GET', '/oncall/pay')).status).toBe(200);
  });

  it('400s on a non-JSON body', async () => {
    expect((await send('POST', '/oncall/pay/rotation', undefined, 'nope')).status).toBe(400);
  });

  it('keeps the old rotation after an invalid replace', async () => {
    await setRotation('pay', ['a']);
    await setRotation('pay', []);
    expect(((await (await send('GET', '/oncall/pay')).json()) as { person: string }).person).toBe('a');
  });

  it('GET /oncall lists the current on-call for every team', async () => {
    await setRotation('pay', ['a', 'b']);
    await setRotation('web', ['x', 'y'], '2026-01-12');
    await setRotation('late', ['z'], '2026-03-01');
    clock = at('2026-01-13T00:00:00Z');
    const res = await send('GET', '/oncall');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { team: 'pay', person: 'b', week_start: '2026-01-12', week_end: '2026-01-19' },
      { team: 'web', person: 'x', week_start: '2026-01-12', week_end: '2026-01-19' },
    ]);
  });

  it('GET /oncall is an empty list with no rotations', async () => {
    const res = await send('GET', '/oncall');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });
});
