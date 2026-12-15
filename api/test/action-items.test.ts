import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type ActionItemRow, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let tick: number;
let pm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const valid = { title: 'Add alert', owner_email: 'Ann@Example.io', due_date: '2026-03-01' };
const add = async (over: Record<string, unknown> = {}) =>
  (await (await send('POST', `/postmortems/${pm}/action-items`, { ...valid, ...over })).json()) as ActionItemRow;

beforeEach(async () => {
  db = openDb(':memory:');
  tick = 0;
  app = createApp(db, { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const inc = ((await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = ((await (await send('POST', `/incidents/${inc}/postmortem`)).json()) as { id: number }).id;
});

describe('POST /postmortems/:id/action-items', () => {
  it('creates with defaults and preserves email case', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, valid);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      postmortem_id: pm, title: 'Add alert', owner_email: 'Ann@Example.io', due_date: '2026-03-01',
      status: 'open', completed_at: null,
    });
  });

  it.each([
    ['empty title', { title: '' }],
    ['blank title', { title: '   ' }],
    ['long title', { title: 'x'.repeat(201) }],
    ['bad email', { owner_email: 'nope' }],
    ['impossible date', { due_date: '2026-02-30' }],
    ['malformed date', { due_date: '03/01/2026' }],
    ['unknown key', { extra: 1 }],
    ['bad status key', { status: 'done' }],
  ])('400 on %s', async (_n, over) => {
    expect((await send('POST', `/postmortems/${pm}/action-items`, { ...valid, ...over })).status).toBe(400);
  });

  it('accepts a title of exactly 200 characters', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: 'x'.repeat(200) });
    expect(res.status).toBe(201);
    expect(((await res.json()) as ActionItemRow).title).toHaveLength(200);
  });

  it('400 on a 201-character title, naming title and the limit', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: 'x'.repeat(201) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues[0]?.path[0]).toBe('title');
    expect(body.issues[0]?.message).toContain('200');
  });

  it('accepts an owner_email of exactly 254 characters, also with padding', async () => {
    const e = emailOfLength(254);
    expect(e).toHaveLength(254);
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, owner_email: e });
    expect(res.status).toBe(201);
    expect(((await res.json()) as ActionItemRow).owner_email).toBe(e);
    const padded = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, owner_email: `  ${e}  ` });
    expect(padded.status).toBe(201);
  });

  it('400 on a 255-character owner_email, naming owner_email and the limit', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, owner_email: emailOfLength(255) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path[0]).toBe('owner_email');
    expect(body.issues[0]?.message).toContain('254');
  });

  const count = () =>
    (db.prepare('SELECT COUNT(*) AS n FROM action_items WHERE postmortem_id = ?').get(pm) as { n: number }).n;

  it('stores the trimmed title', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: '  Add alert  ' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ActionItemRow;
    expect(body.title).toBe('Add alert');
    const list = (await (await send('GET', `/postmortems/${pm}/action-items`)).json()) as ActionItemRow[];
    expect(list[0]?.title).toBe('Add alert');
    const row = db.prepare('SELECT title FROM action_items WHERE id = ?').get(body.id) as { title: string };
    expect(row.title).toBe('Add alert');
  });

  it('keeps interior whitespace', async () => {
    const body = await add({ title: '  a  b  ' });
    expect(body.title).toBe('a  b');
  });

  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['tab and newline', '\t\n'],
    ['nbsp and space', '  '],
  ])('400 and no row on a %s title', async (_n, title) => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    expect(count()).toBe(0);
  });

  it('applies the 254-character owner_email limit after trimming', async () => {
    const it0 = await add();
    const e = emailOfLength(254);
    const res = await send('PATCH', `/action-items/${it0.id}`, { owner_email: ` ${e} ` });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ActionItemRow).owner_email).toBe(e);
  });

  it('400 on a 255-character owner_email and changes nothing', async () => {
    const it0 = await add();
    const res = await send('PATCH', `/action-items/${it0.id}`, { owner_email: emailOfLength(255), title: 'z' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path[0]).toBe('owner_email');
    expect(body.issues[0]?.message).toContain('254');
    const list = (await (await send('GET', `/postmortems/${pm}/action-items`)).json()) as ActionItemRow[];
    expect(list[0]).toMatchObject({ title: it0.title, owner_email: it0.owner_email, updated_at: it0.updated_at });
  });

  it('applies the 200-character limit after trimming', async () => {
    const ok = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: ` ${'x'.repeat(200)} ` });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as ActionItemRow).title).toHaveLength(200);
    expect(count()).toBe(1);
    const bad = await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: ` ${'x'.repeat(201)} ` });
    expect(bad.status).toBe(400);
    expect(count()).toBe(1);
  });

  it('400 on a missing or non-string title', async () => {
    const { title: _t, ...noTitle } = valid;
    expect((await send('POST', `/postmortems/${pm}/action-items`, noTitle)).status).toBe(400);
    expect((await send('POST', `/postmortems/${pm}/action-items`, { ...valid, title: 123 })).status).toBe(400);
    expect(count()).toBe(0);
  });

  it('400 on missing fields', async () => {
    expect((await send('POST', `/postmortems/${pm}/action-items`, { title: 'x' })).status).toBe(400);
    expect((await send('POST', `/postmortems/${pm}/action-items`)).status).toBe(400);
  });

  it('404 on unknown or non-numeric postmortem', async () => {
    expect((await send('POST', '/postmortems/999/action-items', valid)).status).toBe(404);
    expect((await send('POST', '/postmortems/abc/action-items', valid)).status).toBe(404);
  });
});

describe('GET /postmortems/:id/action-items', () => {
  it('is empty for none, 404 for unknown', async () => {
    const res = await send('GET', `/postmortems/${pm}/action-items`);
    expect(await res.json()).toEqual([]);
    expect((await send('GET', '/postmortems/999/action-items')).status).toBe(404);
  });

  it('orders by due_date then id', async () => {
    const a = await add({ title: 'a', due_date: '2026-05-01' });
    const b = await add({ title: 'b', due_date: '2026-04-01' });
    const c = await add({ title: 'c', due_date: '2026-05-01' });
    const list = (await (await send('GET', `/postmortems/${pm}/action-items`)).json()) as ActionItemRow[];
    expect(list.map((i) => i.id)).toEqual([b.id, a.id, c.id]);
  });
});

const emailOfLength = (n: number) => {
  const domain = `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(n - 193)}`;
  return `${'a'.repeat(64)}@${domain}`;
};

describe('PATCH /action-items/:id', () => {
  it('edits each field', async () => {
    const it0 = await add();
    const res = await send('PATCH', `/action-items/${it0.id}`, {
      title: ' New ', owner_email: 'b@x.io', due_date: '2026-04-02',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: 'New', owner_email: 'b@x.io', due_date: '2026-04-02' });
  });

  it('sets completed_at on done, keeps it on done again, clears on reopen', async () => {
    const it0 = await add();
    const done = (await (await send('PATCH', `/action-items/${it0.id}`, { status: 'done' })).json()) as ActionItemRow;
    expect(done.status).toBe('done');
    expect(done.completed_at).not.toBeNull();
    const again = (await (await send('PATCH', `/action-items/${it0.id}`, { status: 'done', title: 'z' })).json()) as ActionItemRow;
    expect(again.completed_at).toBe(done.completed_at);
    expect(again.updated_at).not.toBe(done.updated_at);
    const reopened = (await (await send('PATCH', `/action-items/${it0.id}`, { status: 'open' })).json()) as ActionItemRow;
    expect(reopened).toMatchObject({ status: 'open', completed_at: null });
  });

  it('stores the trimmed title', async () => {
    const it0 = await add();
    const res = await send('PATCH', `/action-items/${it0.id}`, { title: '  Renamed  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: 'Renamed' });
    const list = (await (await send('GET', `/postmortems/${pm}/action-items`)).json()) as ActionItemRow[];
    expect(list[0]?.title).toBe('Renamed');
  });

  it('leaves the item unchanged on a whitespace-only title', async () => {
    const it0 = await add();
    expect((await send('PATCH', `/action-items/${it0.id}`, { title: '   ' })).status).toBe(400);
    const list = (await (await send('GET', `/postmortems/${pm}/action-items`)).json()) as ActionItemRow[];
    expect(list[0]).toMatchObject({ title: it0.title, updated_at: it0.updated_at });
  });

  it('applies the 200-character limit after trimming', async () => {
    const it0 = await add();
    const res = await send('PATCH', `/action-items/${it0.id}`, { title: ` ${'x'.repeat(200)} ` });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ActionItemRow).title).toBe('x'.repeat(200));
    expect((await send('PATCH', `/action-items/${it0.id}`, { title: 'x'.repeat(201) })).status).toBe(400);
  });

  it('400 on empty body, bad status, bad fields; 404 on unknown', async () => {
    const it0 = await add();
    for (const body of [{}, { status: 'wip' }, { title: '' }, { title: '   ' }, { title: '\t\n' }, { owner_email: 'x' }, { due_date: '2026-13-01' }, { nope: 1 }]) {
      expect((await send('PATCH', `/action-items/${it0.id}`, body)).status).toBe(400);
    }
    expect((await send('PATCH', '/action-items/999', { status: 'done' })).status).toBe(404);
  });

  it.each([
    ['empty', { title: '' }],
    ['whitespace', { title: '   ' }],
    ['tab/newline', { title: '\t\n' }],
    ['blank title with a valid status', { title: '  ', status: 'done' }],
  ])('400 on %s title and leaves the item unchanged', async (_name, body) => {
    const it0 = await add();
    const res = await send('PATCH', `/action-items/${it0.id}`, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    const row = db.prepare('SELECT * FROM action_items WHERE id = ?').get(it0.id);
    expect(row).toEqual(it0);
  });
});

describe('DELETE /action-items/:id', () => {
  it('204 then 404', async () => {
    const it0 = await add();
    expect((await send('DELETE', `/action-items/${it0.id}`)).status).toBe(204);
    expect((await send('DELETE', `/action-items/${it0.id}`)).status).toBe(404);
    expect((await send('DELETE', '/action-items/999')).status).toBe(404);
  });
});

describe('published postmortem', () => {
  it('still allows action item changes while the body stays read-only', async () => {
    const it0 = await add();
    db.prepare("UPDATE postmortems SET state = 'published' WHERE id = ?").run(pm);
    expect((await send('PATCH', `/postmortems/${pm}`, { summary: 's' })).status).toBe(409);
    expect((await send('POST', `/postmortems/${pm}/action-items`, valid)).status).toBe(201);
    expect((await send('PATCH', `/action-items/${it0.id}`, { status: 'done' })).status).toBe(200);
    expect((await send('DELETE', `/action-items/${it0.id}`)).status).toBe(204);
  });
});

describe('GET /postmortems/:id', () => {
  it('includes action_items and keeps existing fields', async () => {
    const empty = (await (await send('GET', `/postmortems/${pm}`)).json()) as Record<string, unknown>;
    expect(empty.action_items).toEqual([]);
    expect(empty).toMatchObject({ id: pm, state: 'draft', summary: '' });
    const it0 = await add();
    const body = (await (await send('GET', `/postmortems/${pm}`)).json()) as { action_items: ActionItemRow[] };
    expect(body.action_items.map((i) => i.id)).toEqual([it0.id]);
  });
});

describe('cascade', () => {
  it('removes action items when the postmortem row is deleted', async () => {
    await add();
    db.prepare('DELETE FROM postmortems WHERE id = ?').run(pm);
    expect(db.prepare('SELECT * FROM action_items').all()).toEqual([]);
  });
});
