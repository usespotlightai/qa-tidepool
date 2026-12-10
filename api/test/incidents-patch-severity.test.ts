import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const create = async () =>
  (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV3' }))).id;
type Entry = { kind: string; body: string; author: string | null };
const timeline = async (id: number) => json<Entry[]>(await send('GET', `/incidents/${id}/timeline`));
const sevOf = async (id: number) => (await json<{ severity: string }>(await send('GET', `/incidents/${id}`))).severity;

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
});

describe('PATCH /incidents/:id severity timeline note', () => {
  it('adds a note when severity changes', async () => {
    const id = await create();
    expect((await send('PATCH', `/incidents/${id}`, { severity: 'SEV1' })).status).toBe(200);
    const t = await timeline(id);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ kind: 'note', body: 'Severity changed from SEV3 to SEV1', author: null });
  });

  it('adds nothing for same severity or a title-only patch', async () => {
    const id = await create();
    await send('PATCH', `/incidents/${id}`, { severity: 'SEV3' });
    await send('PATCH', `/incidents/${id}`, { title: 'y' });
    expect(await timeline(id)).toHaveLength(0);
  });

  it('uses X-Tidepool-User as author', async () => {
    const id = await create();
    await send('PATCH', `/incidents/${id}`, { severity: 'SEV2' }, { 'X-Tidepool-User': 'dana' });
    expect((await timeline(id))[0]?.author).toBe('dana');
  });

  it('rejects an over-long header with 400 and changes nothing', async () => {
    const id = await create();
    const res = await send('PATCH', `/incidents/${id}`, { severity: 'SEV1' }, { 'X-Tidepool-User': 'a'.repeat(101) });
    expect(res.status).toBe(400);
    expect(await sevOf(id)).toBe('SEV3');
    expect(await timeline(id)).toHaveLength(0);
  });

  it('records two successive changes in order', async () => {
    const id = await create();
    await send('PATCH', `/incidents/${id}`, { severity: 'SEV1' });
    await send('PATCH', `/incidents/${id}`, { severity: 'SEV2' });
    expect((await timeline(id)).map((e) => e.body)).toEqual([
      'Severity changed from SEV3 to SEV1',
      'Severity changed from SEV1 to SEV2',
    ]);
  });

  it('adds nothing on a 400 body', async () => {
    const id = await create();
    expect((await send('PATCH', `/incidents/${id}`, { severity: 'SEV1', bogus: 1 })).status).toBe(400);
    expect(await timeline(id)).toHaveLength(0);
  });
});
