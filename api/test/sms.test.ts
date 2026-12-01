import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { runEscalations } from '../src/escalate.js';
import { saveServiceRotation } from '../src/service-rotations.js';
import { logSmsSender, type SmsSender } from '../src/sms.js';

const T0 = '2026-01-07T12:00:00.000Z';
const at = (min: number): Date => new Date(Date.parse(T0) + min * 60_000);
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function seed(bobPhone?: string): Db {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'pay')").run();
  saveServiceRotation(db, 1, {
    people: [
      { name: 'Ann', email: 'ann@x.io', phone: '+14155550100' },
      { name: 'Bob', email: 'bob@x.io', phone: bobPhone },
    ],
    handover_weekday: 1,
    start_date: '2026-01-05',
  });
  db.prepare(
    "INSERT INTO incidents (service_id, title, severity, status, created_at, assignee) VALUES (1, 'down', 'SEV2', 'triggered', ?, 'Ann')",
  ).run(T0);
  return db;
}

const quiet = () => ({
  log: vi.spyOn(console, 'log').mockImplementation(() => undefined),
  err: vi.spyOn(console, 'error').mockImplementation(() => undefined),
});
const logged = (spy: { mock: { calls: unknown[][] } }): string =>
  spy.mock.calls.map((c) => String(c[0])).join('\n');

describe('SMS on escalation', () => {
  it('texts the escalation target once, only when escalating', async () => {
    const send = vi.fn<SmsSender['send']>().mockResolvedValue(undefined);
    const db = seed('+14155550123');
    runEscalations(db, at(14), { send });
    runEscalations(db, at(15), { send });
    runEscalations(db, at(15), { send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBe('+14155550123');
    expect(send.mock.calls[0]?.[1]).toContain('incident #1');
  });

  it('skips and logs when the target has no phone, still escalating', async () => {
    const { log } = quiet();
    const send = vi.fn<SmsSender['send']>().mockResolvedValue(undefined);
    const db = seed();
    expect(runEscalations(db, at(15), { send })).toBe(1);
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(logged(log)).toContain('"event":"sms_skipped"');
    expect(db.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE type = 'incident.escalated'").get()).toEqual({ n: 1 });
    vi.restoreAllMocks();
  });

  it('a failing sender does not undo or throw out of the escalation', async () => {
    const { err } = quiet();
    const send = vi.fn<SmsSender['send']>().mockRejectedValue(new Error('boom'));
    const db = seed('+14155550123');
    expect(runEscalations(db, at(15), { send })).toBe(1);
    await flush();
    expect(logged(err)).toContain('"event":"sms_failed"');
    expect(db.prepare('SELECT assignee FROM incidents WHERE id = 1').get()).toEqual({ assignee: 'Bob' });
    vi.restoreAllMocks();
  });

  it('logSmsSender masks the number', async () => {
    const { log } = quiet();
    await logSmsSender.send('+14155550123', 'hi');
    const out = logged(log);
    expect(out).toContain('"event":"sms_sent"');
    expect(out).not.toContain('+14155550123');
    expect(out).toContain('0123');
    vi.restoreAllMocks();
  });
});

describe('rotation phone field', () => {
  const put = (app: ReturnType<typeof createApp>, phone?: unknown) =>
    app.request('/services/1/rotation', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        people: [{ name: 'Ann', email: 'ann@x.io', ...(phone === undefined ? {} : { phone }) }],
        handover_weekday: 'monday',
        start_date: '2026-01-05',
      }),
    });
  const mk = () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'pay')").run();
    return createApp(db);
  };

  it('round-trips a valid phone and omits it when absent', async () => {
    const app = mk();
    const res = await put(app, '+14155550123');
    expect(res.status).toBe(200);
    const body = (await (await app.request('/services/1/rotation')).json()) as { people: unknown[] };
    expect(body.people).toEqual([{ name: 'Ann', email: 'ann@x.io', phone: '+14155550123' }]);
    const cleared = (await (await put(app)).json()) as { people: unknown[] };
    expect(cleared.people).toEqual([{ name: 'Ann', email: 'ann@x.io' }]);
  });

  it('rejects a non-E.164 phone', async () => {
    const res = await put(mk(), '555-0123');
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('phone');
  });
});

describe('phone column migration', () => {
  it('adds phone to an old service_rotation_people table', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const Database = (await import('better-sqlite3')).default;
    const path = join(mkdtempSync(join(tmpdir(), 'tidepool-')), 't.db');
    const old = new Database(path);
    old.exec(
      'CREATE TABLE service_rotation_people (service_id INTEGER NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, UNIQUE (service_id, position))',
    );
    old.close();
    const db = openDb(path);
    const cols = (db.prepare('PRAGMA table_info(service_rotation_people)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('phone');
  });
});
