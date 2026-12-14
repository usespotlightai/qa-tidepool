import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { isEditable, missingRequired } from '../src/domain/postmortem.js';

let app: Hono;
let db: Db;
const FIXED = new Date('2026-03-01T12:00:00.000Z');

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const full = { summary: 's', impact: 'i', root_cause: 'r' };

const mkPostmortem = async (state = 'draft', fields: Record<string, string> = full): Promise<number> => {
  const inc = (await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as {
    id: number;
  };
  await send('POST', `/incidents/${inc.id}/acknowledge`);
  await send('POST', `/incidents/${inc.id}/resolve`);
  const pm = (await (await send('POST', `/incidents/${inc.id}/postmortem`)).json()) as { id: number };
  const f = { summary: '', impact: '', root_cause: '', ...fields };
  db.prepare('UPDATE postmortems SET summary=?, impact=?, root_cause=?, state=? WHERE id=?').run(
    f.summary, f.impact, f.root_cause, state, pm.id,
  );
  return pm.id;
};

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => FIXED });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
});

describe('legal transitions', () => {
  it.each([
    ['submit', 'draft', 'in_review'],
    ['return', 'in_review', 'draft'],
    ['publish', 'in_review', 'published'],
  ])('%s moves %s to %s', async (action, from, to) => {
    const id = await mkPostmortem(from);
    const res = await send('POST', `/postmortems/${id}/${action}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, state: to });
  });

  it('publish sets published_at; earlier states leave it null', async () => {
    const id = await mkPostmortem('draft');
    const sub = (await (await send('POST', `/postmortems/${id}/submit`)).json()) as { published_at: unknown };
    expect(sub.published_at).toBeNull();
    const ret = (await (await send('POST', `/postmortems/${id}/return`)).json()) as { published_at: unknown };
    expect(ret.published_at).toBeNull();
    await send('POST', `/postmortems/${id}/submit`);
    const pub = (await (await send('POST', `/postmortems/${id}/publish`)).json()) as { published_at: unknown };
    expect(pub.published_at).toBe(FIXED.toISOString());
  });
});

describe('illegal transitions', () => {
  it.each([
    ['submit', 'in_review'], ['submit', 'published'],
    ['return', 'draft'], ['return', 'published'],
    ['publish', 'draft'], ['publish', 'published'],
  ])('%s from %s is 409 and changes nothing', async (action, state) => {
    const id = await mkPostmortem(state);
    const res = await send('POST', `/postmortems/${id}/${action}`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(state);
    expect((db.prepare('SELECT state FROM postmortems WHERE id=?').get(id) as { state: string }).state).toBe(state);
  });

  it.each(['submit', 'return', 'publish'])('%s is 404 for unknown and non-numeric ids', async (action) => {
    expect((await send('POST', `/postmortems/999/${action}`)).status).toBe(404);
    expect((await send('POST', `/postmortems/abc/${action}`)).status).toBe(404);
  });
});

describe('required fields', () => {
  const cases: [string, Record<string, string>, string[]][] = [
    ['summary', { ...full, summary: '' }, ['summary']],
    ['impact', { ...full, impact: '' }, ['impact']],
    ['root_cause', { ...full, root_cause: '' }, ['root_cause']],
    ['whitespace-only', { summary: '  ', impact: '\n', root_cause: '\t' }, ['summary', 'impact', 'root_cause']],
  ];
  it.each(cases)('submit with missing %s is 400', async (_n, fields, missing) => {
    const id = await mkPostmortem('draft', fields);
    const res = await send('POST', `/postmortems/${id}/submit`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ missing });
  });

  it.each(cases)('publish with missing %s is 400 and stays in_review', async (_n, fields, missing) => {
    const id = await mkPostmortem('in_review', fields);
    const res = await send('POST', `/postmortems/${id}/publish`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ missing });
    expect((db.prepare('SELECT state FROM postmortems WHERE id=?').get(id) as { state: string }).state).toBe('in_review');
  });

  it('return needs no fields', async () => {
    const id = await mkPostmortem('in_review', {});
    expect((await send('POST', `/postmortems/${id}/return`)).status).toBe(200);
  });

  it('illegal move wins over missing fields', async () => {
    const id = await mkPostmortem('draft', {});
    expect((await send('POST', `/postmortems/${id}/publish`)).status).toBe(409);
  });
});

describe('PATCH editability', () => {
  it.each(['draft', 'in_review'])('allowed in %s', async (state) => {
    const id = await mkPostmortem(state);
    expect((await send('PATCH', `/postmortems/${id}`, { summary: 'new' })).status).toBe(200);
  });

  it('409 once published, even with an invalid body', async () => {
    const id = await mkPostmortem('in_review');
    await send('POST', `/postmortems/${id}/publish`);
    expect((await send('PATCH', `/postmortems/${id}`, { summary: 'new' })).status).toBe(409);
    expect((await send('PATCH', `/postmortems/${id}`, { bogus: 1 })).status).toBe(409);
  });

  it('409 and no write when published while the PATCH body is in flight', async () => {
    const id = await mkPostmortem('in_review');
    const enc = new TextEncoder();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const reading = new Promise<void>((r) => (started = r));
    // pull only runs once the handler asks for body data; highWaterMark 0 stops the runtime pulling early
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(ctrl) {
          started();
          await gate;
          ctrl.enqueue(enc.encode(JSON.stringify({ summary: 'late edit' })));
          ctrl.close();
        },
      },
      { highWaterMark: 0 },
    );
    const pending = app.request(`/postmortems/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body,
      duplex: 'half',
    } as RequestInit);
    await reading;
    expect((await send('POST', `/postmortems/${id}/publish`)).status).toBe(200);
    release();
    expect((await pending).status).toBe(409);
    const row = db.prepare('SELECT summary FROM postmortems WHERE id = ?').get(id) as { summary: string };
    expect(row.summary).toBe('s');
  });
});

describe('domain helpers', () => {
  it('isEditable', () => {
    expect(isEditable({ state: 'draft' })).toBe(true);
    expect(isEditable({ state: 'in_review' })).toBe(true);
    expect(isEditable({ state: 'published' })).toBe(false);
  });
  it('missingRequired trims', () => {
    expect(missingRequired({ summary: ' ', impact: 'x', root_cause: '' })).toEqual(['summary', 'root_cause']);
  });
});

describe('GET /postmortems/:id Cache-Control', () => {
  it('sends no-store on 200 and 404', async () => {
    const id = await mkPostmortem();
    const ok = await send('GET', `/postmortems/${id}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');

    for (const missing of ['999999', 'abc']) {
      const res = await send('GET', `/postmortems/${missing}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
});
