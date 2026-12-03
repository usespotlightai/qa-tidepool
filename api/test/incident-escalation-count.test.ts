import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';
import { addEscalation } from '../src/escalations.js';

let app: Hono;
let db: Db;

const NOW = new Date('2026-01-01T00:00:00Z');
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const mkIncident = async (): Promise<number> => {
  const res = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV2', responder: 'sam' });
  return ((await res.json()) as IncidentRow).id;
};
const esc = { from_name: 'sam', to_name: 'kim', to_email: 'kim@x.io' };
const getCount = async (id: number): Promise<unknown> =>
  ((await (await send('GET', `/incidents/${id}`)).json()) as Record<string, unknown>).escalationCount;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
});

describe('GET /incidents/:id escalationCount', () => {
  it('is 0 for a new incident', async () => {
    expect(await getCount(await mkIncident())).toBe(0);
  });

  it('counts only this incident’s escalations', async () => {
    const id = await mkIncident();
    const other = await mkIncident();
    addEscalation(db, id, esc, NOW);
    addEscalation(db, id, esc, NOW);
    addEscalation(db, other, esc, NOW);
    expect(await getCount(id)).toBe(2);
    expect(await getCount(other)).toBe(1);
  });

  it('is not on the list or the export incident', async () => {
    const id = await mkIncident();
    addEscalation(db, id, esc, NOW);
    const list = (await (await send('GET', '/incidents')).json()) as Record<string, unknown>[];
    expect(list[0]).not.toHaveProperty('escalationCount');
    const exp = (await (await send('GET', `/incidents/${id}/export`)).json()) as { incident: object };
    expect(exp.incident).not.toHaveProperty('escalationCount');
  });

  it('still 404s for an unknown id', async () => {
    expect((await send('GET', '/incidents/999')).status).toBe(404);
  });
});
