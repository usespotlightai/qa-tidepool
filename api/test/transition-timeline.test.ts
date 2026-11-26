import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { listTimeline } from '../src/timeline.js';

let app: Hono;
let db: Db;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (severity: string): Promise<number> => {
  const r = await send('POST', '/incidents', { service_id: serviceId, title: 'x', severity });
  return ((await r.json()) as { id: number }).id;
};

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await s.json()) as { id: number }).id;
});

describe('transition timeline entries', () => {
  it('writes one entry on acknowledge', async () => {
    const id = await create('SEV2');
    expect((await send('POST', `/incidents/${id}/acknowledge`)).status).toBe(200);
    const list = listTimeline(db, id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: 'status_change',
      body: 'Acknowledged (was triggered)',
      author: null,
    });
  });

  it('writes one more entry on resolve', async () => {
    const id = await create('SEV2');
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
    const list = listTimeline(db, id);
    expect(list.map((e) => e.kind)).toEqual(['status_change', 'status_change']);
    expect(list.map((e) => e.body)).toEqual([
      'Acknowledged (was triggered)',
      'Resolved (was acknowledged)',
    ]);
  });

  it('writes one entry when a SEV4 resolves directly', async () => {
    const id = await create('SEV4');
    expect((await send('POST', `/incidents/${id}/resolve`)).status).toBe(200);
    const list = listTimeline(db, id);
    expect(list).toHaveLength(1);
    expect(list[0]?.body).toBe('Resolved (was triggered)');
  });

  it('writes nothing on an invalid transition', async () => {
    const id = await create('SEV2');
    await send('POST', `/incidents/${id}/acknowledge`);
    expect((await send('POST', `/incidents/${id}/acknowledge`)).status).toBe(409);
    expect(listTimeline(db, id)).toHaveLength(1);
  });

  it('writes nothing for an unknown incident', async () => {
    expect((await send('POST', '/incidents/999/acknowledge')).status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get()).toEqual({ n: 0 });
  });

  it('returns 409 and writes nothing when the status changed concurrently', async () => {
    const id = await create('SEV2');
    const prepare = db.prepare.bind(db);
    // Simulate a lost race: the guarded UPDATE matches no row.
    db.prepare = ((sql: string) =>
      prepare(sql.startsWith('UPDATE incidents SET status') ? `${sql} AND 0` : sql)) as Db['prepare'];
    expect((await send('POST', `/incidents/${id}/acknowledge`)).status).toBe(409);
    db.prepare = prepare;
    expect(listTimeline(db, id)).toHaveLength(0);
  });

  it('rolls back the status when the timeline insert fails', async () => {
    const id = await create('SEV2');
    db.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON incident_timeline BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    expect((await send('POST', `/incidents/${id}/acknowledge`)).status).toBe(500);
    const row = db.prepare('SELECT status, acknowledged_at FROM incidents WHERE id = ?').get(id);
    expect(row).toEqual({ status: 'triggered', acknowledged_at: null });
    expect(listTimeline(db, id)).toHaveLength(0);
  });
});
