import type { Hono } from 'hono';
import { createApp } from '../../src/app.js';
import { TEST_KEY } from '../secret-key.js';
import { openDb } from '../../src/db.js';

export const NOW = '2026-01-01T00:00:00.000Z';

type Opts = { json?: unknown; raw?: string };

export async function send(app: Hono, method: string, path: string, opts: Opts = {}) {
  const body = opts.raw !== undefined ? opts.raw : opts.json === undefined ? undefined : JSON.stringify(opts.json);
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    // keep the raw text
  }
  return { status: res.status, body: parsed };
}

// Seed: service 1, webhook 1, SEV1 incident 1 (resolved) with postmortem 1 (draft),
// action item 1 and maintenance window 1 (scheduled). Everything goes through the API.
export async function seed(): Promise<Hono> {
  return (await seedWithDb()).app;
}

// Same seed, also returning the db handle for tests that must write rows the API refuses to.
export async function seedWithDb() {
  const db = openDb(':memory:');
  const app = createApp(db, { now: () => new Date(NOW), secretKey: TEST_KEY });
  await send(app, 'POST', '/services', { json: { name: 'api', owner_team: 'core' } });
  await send(app, 'POST', '/webhooks', { json: { url: 'http://localhost:9/h', event_types: ['incident.created'] } });
  await send(app, 'POST', '/incidents', { json: { service_id: 1, title: 'down', severity: 'SEV1' } });
  await send(app, 'POST', '/incidents/1/acknowledge');
  await send(app, 'POST', '/incidents/1/resolve');
  const pm = await send(app, 'POST', '/incidents/1/postmortem');
  if (pm.status !== 201) throw new Error(`seed: postmortem not created (${pm.status})`);
  await send(app, 'POST', '/postmortems/1/action-items', {
    json: { title: 't', owner_email: 'a@b.co', due_date: '2026-02-01' },
  });
  await send(app, 'POST', '/services/1/maintenance', {
    json: { title: 'm', starts_at: '2026-01-02T00:00:00.000Z', ends_at: '2026-01-02T01:00:00.000Z' },
  });
  return { app, db };
}
