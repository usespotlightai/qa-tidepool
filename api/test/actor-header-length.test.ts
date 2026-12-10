import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

describe('X-Tidepool-User length', () => {
  let db: Db;
  let svc: number;
  const app = () => createApp(db);
  const post = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    app().request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const mk = async () =>
    ((await (await post('/incidents', {}, { service_id: svc, title: 't', severity: 'SEV1' })).json()) as { id: number }).id;
  const row = (id: number) =>
    db.prepare('SELECT status, acknowledged_by, resolved_by FROM incidents WHERE id = ?').get(id) as {
      status: string;
      acknowledged_by: string | null;
      resolved_by: string | null;
    };
  const counts = () => ({
    timeline: (db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get() as { n: number }).n,
    events: (db.prepare('SELECT COUNT(*) AS n FROM webhook_events').get() as { n: number }).n,
  });
  const ok = 'a'.repeat(100);
  const long = 'a'.repeat(101);

  beforeEach(async () => {
    db = openDb(':memory:');
    svc = ((await (await post('/services', {}, { name: 'checkout', owner_team: 'payments' })).json()) as { id: number }).id;
  });

  it('accepts 100 characters on acknowledge and resolve and stores them whole', async () => {
    const id = await mk();
    expect((await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': ok })).status).toBe(200);
    expect((await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': ok })).status).toBe(200);
    expect(row(id).acknowledged_by).toBe(ok);
    expect(row(id).resolved_by).toBe(ok);
  });

  it('accepts 100 characters padded with spaces, stored trimmed', async () => {
    const id = await mk();
    expect((await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': `  ${ok}  ` })).status).toBe(200);
    expect(row(id).acknowledged_by).toBe(ok);
  });

  it('rejects 101 characters on acknowledge, resolve and reopen without writing anything', async () => {
    const id = await mk();
    let before = counts();
    let res = await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': long });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['X-Tidepool-User']);
    expect(row(id).status).toBe('triggered');
    expect(counts()).toEqual(before);

    await post(`/incidents/${id}/acknowledge`);
    before = counts();
    res = await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': long });
    expect(res.status).toBe(400);
    expect(row(id).status).toBe('acknowledged');
    expect(counts()).toEqual(before);

    await post(`/incidents/${id}/resolve`);
    before = counts();
    res = await post(`/incidents/${id}/reopen`, { 'X-Tidepool-User': long });
    expect(res.status).toBe(400);
    expect(row(id).status).toBe('resolved');
    expect(counts()).toEqual(before);
  });

  it('answers 400, not 409, on an already-acknowledged incident', async () => {
    const id = await mk();
    await post(`/incidents/${id}/acknowledge`);
    expect((await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': long })).status).toBe(400);
    expect((await post(`/incidents/${id}/acknowledge`)).status).toBe(409);
  });
});
