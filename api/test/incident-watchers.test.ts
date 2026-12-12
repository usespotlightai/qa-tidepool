import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

type Inc = IncidentRow & { watchers: string[] };

let app: Hono;
let db: Db;
let id: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const put = (watchers: unknown, target: string | number = id) =>
  send('PUT', `/incidents/${target}/watchers`, { watchers });
const mkIncident = async (): Promise<number> => {
  const i = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV2', responder: 'sam' });
  return ((await i.json()) as IncidentRow).id;
};

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-01-01T00:00:00Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  id = await mkIncident();
});

const notes = (): { body: string; created_at: string }[] =>
  db
    .prepare("SELECT body, created_at FROM incident_timeline WHERE incident_id = ? AND body LIKE 'watchers:%' ORDER BY id")
    .all(id) as { body: string; created_at: string }[];

describe('watchers timeline note', () => {
  it('lists added, removed and mixed changes sorted', async () => {
    await put(['b@x.io', 'a@x.io']);
    await put(['b@x.io', 'a@x.io', 'c@x.io']);
    await put(['c@x.io']);
    await put(['z@x.io', 'd@x.io', 'c@x.io']);
    expect(notes().map((n) => n.body)).toEqual([
      'watchers: added a@x.io, b@x.io',
      'watchers: added c@x.io',
      'watchers: removed a@x.io, b@x.io',
      'watchers: added d@x.io, z@x.io',
    ]);
  });

  it('notes a clear and stamps the injected time', async () => {
    await put(['a@x.io']);
    await put([]);
    expect(notes().map((n) => n.body)).toEqual(['watchers: added a@x.io', 'watchers: removed a@x.io']);
    expect(notes()[1]!.created_at).toContain('2026-01-01T00:00:00');
  });

  it('writes nothing for the same list, reordered or duplicated', async () => {
    await put(['a@x.io', 'b@x.io']);
    await put(['a@x.io', 'b@x.io']);
    await put(['b@x.io', 'a@x.io', 'A@x.io']);
    expect(notes()).toHaveLength(1);
  });

  it('writes nothing for a case-only respelling but stores it', async () => {
    await put(['sam@x.io']);
    const res = await put(['Sam@x.io']);
    expect(((await res.json()) as Inc).watchers).toEqual(['Sam@x.io']);
    expect(notes()).toHaveLength(1);
  });

  it('writes nothing on a 400 or 404', async () => {
    await put(['not-an-email']);
    await put(['a@x.io'], 999);
    expect(notes()).toHaveLength(0);
  });
});

describe('PUT /incidents/:id/watchers', () => {
  it('replaces, sorts, and shows on GET', async () => {
    let res = await put(['b@x.io', 'A@x.io']);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Inc).watchers).toEqual(['A@x.io', 'b@x.io']);
    res = await put(['c@x.io']);
    expect(((await res.json()) as Inc).watchers).toEqual(['c@x.io']);
    const got = (await (await send('GET', `/incidents/${id}`)).json()) as Inc;
    expect(got.watchers).toEqual(['c@x.io']);
  });

  it('clears with an empty list; new incidents have []', async () => {
    await put(['a@x.io']);
    expect(((await (await put([])).json()) as Inc).watchers).toEqual([]);
    expect(((await (await send('GET', `/incidents/${id}`)).json()) as Inc).watchers).toEqual([]);
  });

  it('trims and collapses case variants, first spelling wins', async () => {
    const res = await put([' Sam@X.io ', 'sam@x.io', 'a@x.io']);
    expect(((await res.json()) as Inc).watchers).toEqual(['a@x.io', 'Sam@X.io']);
  });

  it('allows 20, rejects 21 distinct', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => `u${i}@x.io`);
    expect((await put(mk(20))).status).toBe(200);
    const res = await put(mk(21));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('watchers');
    // duplicates collapse before the limit
    expect((await put([...mk(20), 'U0@x.io'])).status).toBe(200);
  });

  it('rejects bad emails, non-arrays and unknown keys naming watchers', async () => {
    for (const bad of [['nope'], 'a@x.io', [1]]) {
      const res = await put(bad);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('watchers');
    }
    expect((await send('PUT', `/incidents/${id}/watchers`, { watchers: [], extra: 1 })).status).toBe(400);
  });

  it('404s for unknown and non-numeric ids', async () => {
    const res = await put([], 999);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 999 not found' });
    expect((await put([], 'abc')).status).toBe(404);
  });

  it('is idempotent and leaves other incidents alone', async () => {
    const other = await mkIncident();
    await put(['a@x.io'], other);
    await put(['b@x.io']);
    await put(['b@x.io']);
    expect(((await (await send('GET', `/incidents/${id}`)).json()) as Inc).watchers).toEqual(['b@x.io']);
    expect(((await (await send('GET', `/incidents/${other}`)).json()) as Inc).watchers).toEqual(['a@x.io']);
  });

  it('cascades on incident delete', async () => {
    await put(['a@x.io']);
    db.prepare('DELETE FROM incident_timeline WHERE incident_id = ?').run(id);
    db.prepare('DELETE FROM incidents WHERE id = ?').run(id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM incident_watchers').get()).toEqual({ n: 0 });
  });
});
