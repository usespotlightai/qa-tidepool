import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

const add = async (team: string, name: string, kind: 'email' | 'slack' = 'email') => {
  const body = kind === 'email' ? { kind, address: 'a@example.com', name } : { kind, webhook_url: 'https://hooks.slack.com/services/T/B/x', name };
  const res = await app.request(`/teams/${team}/channels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
};
const list = async (qs: string) => {
  const res = await app.request(`/teams/platform/channels?${qs}`);
  return { res, names: res.status === 200 ? ((await res.json()) as { name: string }[]).map((c) => c.name) : [] };
};

beforeEach(async () => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('web', 'other');
  await add('platform', 'Oncall Pager');
  await add('platform', 'team-oncall-slack', 'slack');
  await add('platform', 'Billing');
  await add('platform', '100% sure');
  await add('platform', 'a_c');
  await add('platform', 'abc');
  await add('other', 'oncall other');
});

afterEach(() => vi.restoreAllMocks());

describe('GET /teams/:team/channels?q=', () => {
  it('matches a case-insensitive substring in the middle of a name', async () => {
    const { res, names } = await list('q=ONCALL');
    expect(names).toEqual(['Oncall Pager', 'team-oncall-slack']);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('gives [] and total 0 when nothing matches', async () => {
    const { res, names } = await list('q=zzz');
    expect(names).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('counts all matches with limit', async () => {
    const { res, names } = await list('q=oncall&limit=1');
    expect(names).toHaveLength(1);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('treats % and _ literally', async () => {
    expect((await list('q=%25')).names).toEqual(['100% sure']);
    expect((await list('q=a_c')).names).toEqual(['a_c']);
  });

  it('trims the value', async () => {
    expect((await list('q=%20billing%20')).names).toEqual(['Billing']);
  });

  it.each(['q=', 'q=%20%20', 'q=a&q=b', `q=${'a'.repeat(65)}`])('rejects %s with 400', async (qs) => {
    expect((await list(qs)).res.status).toBe(400);
  });

  it('combines with kind', async () => {
    const { res, names } = await list('q=oncall&kind=slack');
    expect(names).toEqual(['team-oncall-slack']);
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('keeps the filtered total on 304', async () => {
    const first = await app.request('/teams/platform/channels?q=oncall');
    const res = await app.request('/teams/platform/channels?q=oncall', { headers: { 'if-none-match': first.headers.get('etag')! } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('logs q_len, not the text', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await list('q=oncall');
    const line = spy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('channels.list '))!;
    expect(line).toContain('q_len=6');
    expect(line).not.toContain('oncall');
  });
});
