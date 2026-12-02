import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const dir = mkdtempSync(join(tmpdir(), 'tidepool-name-'));
let n = 0;
const newPath = (): string => join(dir, `db-${n++}.sqlite`);

type Row = { id: number; name: string };
const names = (db: ReturnType<typeof openDb>): Row[] =>
  db.prepare('SELECT id, name FROM services ORDER BY id').all() as Row[];

// Old schema: what openDb builds, minus the unique index and the migrations table, then with duplicates.
const makeOldDb = (path: string): void => {
  const db = openDb(path);
  db.exec('DROP INDEX idx_services_name_unique; DROP TABLE service_name_migrations');
  const svc = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  for (const name of ['Checkout', 'checkout ', 'CHECKOUT', 'Checkout (2)', 'billing', ' Billing']) {
    svc.run(name, 'payments');
  }
  // children on duplicated ids 2 and 3
  db.prepare(
    "INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (2, 't', 'SEV2', 'triggered', '2026-01-01T00:00:00.000Z')",
  ).run();
  db.prepare("INSERT INTO service_rotations (service_id, handover_weekday, start_date) VALUES (3, 1, '2026-01-01')").run();
  db.prepare("INSERT INTO service_rotation_people (service_id, position, name, email) VALUES (3, 0, 'A', 'a@x.io')").run();
  db.prepare(
    'INSERT INTO budget_alerts (service_id, triggered_at, burn_rate_1h, threshold) VALUES (2, ?, 5, 2)',
  ).run('2026-01-01T00:00:00.000Z');
  db.prepare(
    "INSERT INTO probe_results (probe, service_id, url, ok, latency_ms, checked_at, received_at) VALUES ('p', 3, 'http://x', 1, 5, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
  ).run();
  db.prepare(
    "INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (2, 'm', '2026-02-01T00:00:00.000Z', '2026-02-01T01:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
  ).run();
  db.close();
};

const childCounts = (db: ReturnType<typeof openDb>): unknown[] => [
  db.prepare('SELECT id, service_id FROM incidents').all(),
  db.prepare('SELECT service_id FROM service_rotations').all(),
  db.prepare('SELECT service_id, email FROM service_rotation_people').all(),
  db.prepare('SELECT service_id FROM budget_alerts').all(),
  db.prepare('SELECT service_id FROM probe_results').all(),
  db.prepare('SELECT service_id FROM maintenance_windows').all(),
];

describe('service name dedup migration', () => {
  it('renames later duplicates, keeps ids and children, records the renames', () => {
    const path = newPath();
    makeOldDb(path);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const db = openDb(path);
    expect(names(db)).toEqual([
      { id: 1, name: 'Checkout' },
      { id: 2, name: 'checkout (3)' },
      { id: 3, name: 'CHECKOUT (4)' },
      { id: 4, name: 'Checkout (2)' },
      { id: 5, name: 'billing' },
      { id: 6, name: 'Billing (2)' },
    ]);
    expect(childCounts(db)).toEqual([
      [{ id: 1, service_id: 2 }],
      [{ service_id: 3 }],
      [{ service_id: 3, email: 'a@x.io' }],
      [{ service_id: 2 }],
      [{ service_id: 3 }],
      [{ service_id: 2 }],
    ]);
    expect(
      db.prepare('SELECT service_id, old_name, new_name FROM service_name_migrations ORDER BY id').all(),
    ).toEqual([
      { service_id: 2, old_name: 'checkout ', new_name: 'checkout (3)' },
      { service_id: 3, old_name: 'CHECKOUT', new_name: 'CHECKOUT (4)' },
      { service_id: 6, old_name: ' Billing', new_name: 'Billing (2)' },
    ]);
    expect(info).toHaveBeenCalledWith(
      'migration service_name_dedup renamed id=2 old="checkout " new="checkout (3)"',
    );
    expect(info).toHaveBeenCalledWith('migration service_name_dedup renamed=3');
    db.close();
    info.mockRestore();
  });

  it('is a no-op on re-run', () => {
    const path = newPath();
    makeOldDb(path);
    const first = openDb(path);
    const before = names(first);
    first.close();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const db = openDb(path);
    expect(names(db)).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS c FROM service_name_migrations').get()).toEqual({ c: 3 });
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('service_name_dedup'));
    db.close();
    info.mockRestore();
  });

  it('the RUNBOOK revert SQL restores the original names', () => {
    const path = newPath();
    makeOldDb(path);
    const original = (() => {
      const d = openDb(':memory:');
      d.close();
      return ['Checkout', 'checkout ', 'CHECKOUT', 'Checkout (2)', 'billing', ' Billing'];
    })();
    const db = openDb(path);
    const runbook = readFileSync(new URL('../../RUNBOOK.md', import.meta.url), 'utf8');
    const section = runbook.slice(runbook.indexOf('## Service name uniqueness migration'));
    const sql = /```sql\n([\s\S]*?)```/.exec(section)?.[1];
    expect(sql).toBeDefined();
    db.exec(sql as string);
    expect(names(db).map((r) => r.name)).toEqual(original);
    expect(db.prepare('SELECT COUNT(*) AS c FROM service_name_migrations').get()).toEqual({ c: 0 });
    db.close();
  });

  it('works on a fresh DB and the index rejects a raw duplicate', () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('Checkout', 't')").run();
    expect(() => db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout ', 't')").run()).toThrow(
      /UNIQUE/,
    );
    expect(db.prepare('SELECT COUNT(*) AS c FROM service_name_migrations').get()).toEqual({ c: 0 });
  });
});

describe('service name uniqueness API', () => {
  const app = createApp(openDb(':memory:'));
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const create = async (name: string) =>
    (await (await send('POST', '/services', { name, owner_team: 't' })).json()) as { id: number };

  it('POST duplicates give 409', async () => {
    await create('Orders');
    for (const name of ['orders', 'ORDERS', 'Orders ']) {
      const res = await send('POST', '/services', { name, owner_team: 't' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'service name already in use' });
    }
  });

  it('POST rejects a non-ASCII case clash the DB index would not catch', async () => {
    await create('Café');
    expect((await send('POST', '/services', { name: 'CAFÉ', owner_team: 't' })).status).toBe(409);
  });

  it('PATCH to another name gives 409; own name, case and untouched name give 200', async () => {
    const a = await create('Alpha');
    const b = await create('Beta');
    const clash = await send('PATCH', `/services/${b.id}`, { name: 'alpha ' });
    expect(clash.status).toBe(409);
    expect(await clash.json()).toEqual({ error: 'service name already in use' });
    expect((await send('PATCH', `/services/${a.id}`, { name: 'Alpha' })).status).toBe(200);
    expect((await send('PATCH', `/services/${a.id}`, { name: 'ALPHA' })).status).toBe(200);
    expect((await send('PATCH', `/services/${a.id}`, { name: 'alpha  ' })).status).toBe(200);
    expect((await send('PATCH', `/services/${b.id}`, { priority: 2 })).status).toBe(200);
  });
});
