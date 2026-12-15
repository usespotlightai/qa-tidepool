import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

describe('POST /incidents/:id/timeline author from X-Tidepool-User', () => {
  let db: Db;
  let incId: number;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    createApp(db).request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const note = (body: unknown, headers: Record<string, string> = {}) => post(`/incidents/${incId}/timeline`, body, headers);
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get() as { n: number }).n;

  beforeEach(async () => {
    db = openDb(':memory:');
    const svc = ((await (await post('/services', { name: 's', owner_team: 'p' })).json()) as { id: number }).id;
    incId = ((await (await post('/incidents', { service_id: svc, title: 't', severity: 'SEV3' })).json()) as { id: number }).id;
  });

  it('uses the trimmed header when the body has no author', async () => {
    const res = await note({ body: 'hi' }, { 'X-Tidepool-User': '  alice ' });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { author: string }).author).toBe('alice');
    const list = (await (await createApp(db).request(`/incidents/${incId}/timeline`)).json()) as { author: string | null }[];
    expect(list.at(-1)?.author).toBe('alice');
  });

  it('lets a body author win', async () => {
    const res = await note({ body: 'hi', author: 'bob' }, { 'X-Tidepool-User': 'alice' });
    expect(((await res.json()) as { author: string }).author).toBe('bob');
  });

  it('leaves the author null with no header or a blank one', async () => {
    expect(((await (await note({ body: 'a' })).json()) as { author: null }).author).toBeNull();
    expect(((await (await note({ body: 'a' }, { 'X-Tidepool-User': '   ' })).json()) as { author: null }).author).toBeNull();
  });

  it('accepts 100 characters and rejects 101 without writing', async () => {
    const ok = await note({ body: 'a' }, { 'X-Tidepool-User': 'a'.repeat(100) });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { author: string }).author).toBe('a'.repeat(100));
    const before = count();
    const long = { 'X-Tidepool-User': 'a'.repeat(101) };
    for (const body of [{ body: 'a' }, { body: 'a', author: 'bob' }]) {
      const res = await note(body, long);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('X-Tidepool-User');
    }
    expect(count()).toBe(before);
  });

  it('keeps 404 and 415 ahead of the header check', async () => {
    const long = { 'X-Tidepool-User': 'a'.repeat(101) };
    expect((await post('/incidents/99999/timeline', { body: 'a' }, long)).status).toBe(404);
    expect((await note({ body: 'a' }, { ...long, 'content-type': 'text/plain' })).status).toBe(415);
  });
});
