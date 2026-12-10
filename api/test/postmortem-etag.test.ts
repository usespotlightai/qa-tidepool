import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (headers: Record<string, string> = {}, id: string | number = pm) => send('GET', `/postmortems/${id}`, undefined, headers);
const etagOf = async () => (await get()).headers.get('etag') as string;
const addItem = async () =>
  json<{ id: number }>(
    await send('POST', `/postmortems/${pm}/action-items`, { title: 'fix', owner_email: 'a@example.com', due_date: '2026-07-01' }),
  );

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /postmortems/:id ETag', () => {
  it('sends a stable weak ETag on 200 with the full body', async () => {
    await addItem();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
    const body = await json<{ id: number; action_items: unknown[] }>(res);
    expect(body.id).toBe(pm);
    expect(body.action_items).toHaveLength(1);
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = await etagOf();
    const res = await get({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const res = await get({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect((await json<{ id: number }>(res)).id).toBe(pm);
  });

  it('uses weak comparison, lists and *', async () => {
    const etag = await etagOf();
    expect((await get({ 'if-none-match': etag.slice(2) })).status).toBe(304);
    expect((await get({ 'if-none-match': `W/"x", ${etag}` })).status).toBe(304);
    expect((await get({ 'if-none-match': '*' })).status).toBe(304);
  });

  it('changes after a PATCH of summary or timeline', async () => {
    const e0 = await etagOf();
    await send('PATCH', `/postmortems/${pm}`, { summary: 'changed' });
    const e1 = await etagOf();
    expect(e1).not.toBe(e0);
    expect((await send('PATCH', `/postmortems/${pm}`, { timeline: [{ at: '2026-06-15T10:00:00Z', kind: 'note', text: 'paged' }] })).status).toBe(200);
    expect(await etagOf()).not.toBe(e1);
    expect((await get({ 'if-none-match': e0 })).status).toBe(200);
  });

  it('changes after an action item is added or edited', async () => {
    const e0 = await etagOf();
    const item = await addItem();
    const e1 = await etagOf();
    expect(e1).not.toBe(e0);
    expect((await get({ 'if-none-match': e0 })).status).toBe(200);
    const patched = await send('PATCH', `/action-items/${item.id}`, { status: 'done' });
    expect(patched.status).toBe(200);
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get({ 'if-none-match': e1 })).status).toBe(200);
  });

  it('changes after a state transition', async () => {
    await send('PATCH', `/postmortems/${pm}`, { summary: 's', impact: 'i', root_cause: 'r' });
    const e0 = await etagOf();
    expect((await send('POST', `/postmortems/${pm}/submit`)).status).toBe(200);
    expect(await etagOf()).not.toBe(e0);
  });

  it('sends no ETag on 404, even for If-None-Match: *', async () => {
    for (const id of ['9999', 'abc']) {
      const res = await get({ 'if-none-match': '*' }, id);
      expect(res.status).toBe(404);
      expect(res.headers.get('etag')).toBeNull();
    }
  });
});
