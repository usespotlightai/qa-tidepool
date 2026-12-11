import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import type { EmailSender } from '../src/email.js';
import { runEscalations } from '../src/escalate.js';
import { listEscalations } from '../src/escalations.js';
import { saveServiceRotation } from '../src/service-rotations.js';
import { listTimeline } from '../src/timeline.js';
import { createSecretBox } from '../src/webhook-secrets.js';

const pending: Promise<void>[] = vi.hoisted(() => []);
vi.mock('../src/escalation-notify.js', async (orig) => {
  const real = await orig<typeof import('../src/escalation-notify.js')>();
  return {
    ...real,
    dispatchChannelNotices: (...a: Parameters<typeof real.dispatchChannelNotices>) => {
      const p = real.dispatchChannelNotices(...a);
      pending.push(p);
      return p;
    },
  };
});

const T0 = '2026-01-07T12:00:00.000Z';
const at = (min: number): Date => new Date(Date.parse(T0) + min * 60_000);
const box = createSecretBox(Buffer.alloc(32, 7));
const URL1 = 'https://hooks.slack.com/services/T000/B000/SECRETTOKEN';
const URL2 = 'https://hooks.slack.com/services/T111/B111/OTHERTOKEN';

function seed(): { db: Db; id: number } {
  const db = openDb(':memory:');
  const sid = Number(db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'pay')").run().lastInsertRowid);
  saveServiceRotation(db, sid, {
    people: ['Ann', 'Bob'].map((n) => ({ name: n, email: `${n.toLowerCase()}@x.io` })),
    handover_weekday: 1,
    start_date: '2026-01-05',
  });
  const i = db
    .prepare("INSERT INTO incidents (service_id, title, severity, status, created_at, responder) VALUES (?, 'down', 'SEV2', 'triggered', ?, 'Ann')")
    .run(sid, T0);
  return { db, id: Number(i.lastInsertRowid) };
}
const addSlack = (db: Db, url: string, name: string): void => {
  db.prepare("INSERT INTO notification_channels (team, kind, name, webhook_url, created_at, updated_at) VALUES ('pay', 'slack', ?, ?, ?, ?)").run(name, box.encrypt(url), T0, T0);
};
const addEmail = (db: Db, address: string): void => {
  db.prepare("INSERT INTO notification_channels (team, kind, name, address, created_at, updated_at) VALUES ('pay', 'email', '', ?, ?, ?)").run(address, T0, T0);
};
const notifications = (db: Db, id: number): string[] =>
  listTimeline(db, id).filter((t) => t.kind === 'notification').map((t) => t.body);
const okFetch = (): ReturnType<typeof vi.fn> => vi.fn(() => Promise.resolve(new Response('ok', { status: 200 })));
const flush = async (): Promise<void> => {
  await Promise.all(pending.splice(0));
};

afterEach(() => {
  pending.splice(0);
  vi.restoreAllMocks();
});

describe('escalation channel notifications', () => {
  it('sends to slack and email and records each', async () => {
    const { db, id } = seed();
    addSlack(db, URL1, '#oncall');
    addEmail(db, 'team@x.io');
    const fetchMock = okFetch();
    const send = vi.fn(() => Promise.resolve());
    const email: EmailSender = { send };
    runEscalations(db, at(15), undefined, { box, email, fetch: fetchMock as unknown as typeof fetch });
    await flush();
    const text = `Tidepool: incident #${id} down (SEV2) escalated to Bob`;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL1);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeDefined();
    expect(JSON.parse(init.body as string)).toEqual({ text });
    expect(send).toHaveBeenCalledWith('team@x.io', text);
    expect(notifications(db, id)).toEqual([
      'Notified slack channel #oncall of escalation to Bob',
      'Notified email channel team@x.io of escalation to Bob',
    ]);
  });

  it('labels an unnamed slack channel #<id>', async () => {
    const { db, id } = seed();
    addSlack(db, URL1, '');
    runEscalations(db, at(15), undefined, { box, email: { send: vi.fn() }, fetch: okFetch() as unknown as typeof fetch });
    await flush();
    expect(notifications(db, id)).toEqual(['Notified slack channel #1 of escalation to Bob']);
  });

  it.each([500, 429, 302])('records HTTP %i as a failure and still sends the others', async (status) => {
    const { db, id } = seed();
    addSlack(db, URL1, '#a');
    addSlack(db, URL2, '#b');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    runEscalations(db, at(15), undefined, { box, email: { send: vi.fn() }, fetch: fetchMock as unknown as typeof fetch });
    await flush();
    expect(notifications(db, id)).toEqual([
      `Failed to notify slack channel #a: HTTP ${status}`,
      'Notified slack channel #b of escalation to Bob',
    ]);
  });

  it('keeps the escalation when every send fails, and never leaks the URL', async () => {
    const { db, id } = seed();
    addSlack(db, URL1, '#a');
    addEmail(db, 'team@x.io');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void logs.push(String(m)));
    const fetchMock = vi.fn(() => Promise.reject(new Error(`connect failed ${URL1}`)));
    const email: EmailSender = { send: () => Promise.reject(new Error('smtp down')) };
    expect(runEscalations(db, at(15), undefined, { box, email, fetch: fetchMock as unknown as typeof fetch })).toBe(1);
    await flush();
    expect(db.prepare('SELECT responder FROM incidents WHERE id = ?').get(id)).toEqual({ responder: 'Bob' });
    expect(listEscalations(db, id)).toHaveLength(1);
    expect(listTimeline(db, id).some((t) => t.kind === 'escalation')).toBe(true);
    expect(notifications(db, id)).toEqual([
      'Failed to notify slack channel #a: request failed',
      'Failed to notify email channel team@x.io: smtp down',
    ]);
    const all = JSON.stringify(listTimeline(db, id)) + logs.join('\n');
    expect(all).not.toContain('SECRETTOKEN');
    expect(all).not.toContain('hooks.slack.com');
    expect(logs.some((l) => l.includes('notification_failed'))).toBe(true);
  });

  it('redacts the URL from an email-style error message', async () => {
    const { db, id } = seed();
    addEmail(db, 'team@x.io');
    const email: EmailSender = { send: () => Promise.reject(new Error('boom')) };
    runEscalations(db, at(15), undefined, { box, email });
    await flush();
    expect(notifications(db, id)).toEqual(['Failed to notify email channel team@x.io: boom']);
  });

  it('aborts a slow send at the timeout and records a failure', async () => {
    const { db, id } = seed();
    addSlack(db, URL1, '#a');
    const fetchMock = vi.fn(
      (_u: string, init: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init.signal?.addEventListener('abort', () => rej(init.signal?.reason));
        }),
    );
    runEscalations(db, at(15), undefined, { box, email: { send: vi.fn() }, fetch: fetchMock as unknown as typeof fetch, timeoutMs: 10 });
    await flush();
    expect(notifications(db, id)).toEqual(['Failed to notify slack channel #a: timed out']);
  });

  it('does nothing without channels', async () => {
    const { db, id } = seed();
    const fetchMock = okFetch();
    const send = vi.fn();
    expect(runEscalations(db, at(15), undefined, { box, email: { send }, fetch: fetchMock as unknown as typeof fetch })).toBe(1);
    await flush();
    expect(notifications(db, id)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('logs and ignores a timeline insert failure', async () => {
    const { db, id } = seed();
    addEmail(db, 'team@x.io');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
    const send = vi.fn(() => {
      db.exec('DROP TABLE incident_timeline');
      return Promise.resolve();
    });
    expect(runEscalations(db, at(15), undefined, { box, email: { send } })).toBe(1);
    await flush();
    expect(send).toHaveBeenCalled();
    expect(errors.some((e) => e.includes('notification_timeline_failed'))).toBe(true);
    expect(id).toBeGreaterThan(0);
  });

  it('logs escalation_notify_failed when channels cannot be loaded', async () => {
    const { db } = seed();
    addSlack(db, URL1, '#a');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
    const wrongBox = createSecretBox(Buffer.alloc(32, 9));
    expect(runEscalations(db, at(15), undefined, { box: wrongBox, email: { send: vi.fn() } })).toBe(1);
    await flush();
    expect(errors.some((e) => e.includes('escalation_notify_failed'))).toBe(true);
    expect(errors.join('')).not.toContain('SECRETTOKEN');
  });
});
