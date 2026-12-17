import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../api/src/app.js';
import { openDb } from '../../api/src/db.js';
import { runEscalations } from '../../api/src/escalate.js';
import { TEST_KEY } from '../../api/test/secret-key.js';
import { main } from '../src/main.js';

const NOW = new Date('2026-01-06T00:00:00Z');
const BASE = 'http://tidepool.test';

describe('e2e against the real app', () => {
  let run: (...argv: string[]) => Promise<{ code: number; out: string; err: string }>;
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    const db = openDb(':memory:');
    const app = createApp(db, { now: () => NOW, secretKey: TEST_KEY });
    const send = async (method: string, path: string, body: unknown) => {
      const res = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return (await res.json()) as { id: number };
    };
    const rotation = (people: { name: string; email: string }[]) => ({
      people,
      handover_weekday: 'monday',
      start_date: '2026-01-05',
    });
    const billing = await send('POST', '/services', { name: 'Billing', owner_team: 'payments' });
    const search = await send('POST', '/services', { name: 'Search', owner_team: 'discovery' });
    await send('POST', '/services', { name: 'Docs', owner_team: 'docs' });
    await send('PUT', `/services/${billing.id}/rotation`, rotation([{ name: 'Ada Lovelace', email: 'ada@example.com' }]));
    await send(
      'PUT',
      `/services/${search.id}/rotation`,
      rotation([
        { name: 'Bob Barker', email: 'bob@example.com' },
        { name: 'Cy Young', email: 'cy@example.com' },
      ]),
    );
    const inc = async (key: string, service_id: number, title: string, severity: string, responder?: string) => {
      ids[key] = (await send('POST', '/incidents', { service_id, title, severity, responder })).id;
    };
    await inc('acked', billing.id, 'Payments failing', 'SEV1', 'ann');
    await inc('unacked', billing.id, 'Checkout down', 'SEV1');
    await inc('search3', search.id, 'Slow queries', 'SEV3', 'Bob Barker');
    await inc('search4', search.id, 'Stale index', 'SEV4');
    await send('POST', `/incidents/${ids.search4}/resolve`, {});
    runEscalations(db, new Date('2026-01-06T01:00:00Z'));

    run = async (...argv) => {
      let out = '';
      let err = '';
      const code = await main([...argv, '--url', BASE], {}, {
        fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
          app.fetch(new Request(input, init))) as typeof fetch,
        out: (s) => (out += s),
        err: (s) => (err += s),
      });
      return { code, out, err };
    };
  });

  // The CLI ages incidents against the real clock, so ages and note times are matched loosely.
  const age = '\\d+[smhd]';
  const row = (cells: string[]) => new RegExp(`^${cells.join('\\s+')}$`);
  const lines = (out: string) => out.trimEnd().split('\n');

  it('lists open incidents by default', async () => {
    const { code, out, err } = await run('incidents', 'list');
    expect(code).toBe(0);
    expect(err).toBe('');
    const l = lines(out);
    expect(l[0]).toBe('ID  SEV   STATUS     SERVICE  RESPONDER     AGE/CREATED  TITLE');
    expect(l).toHaveLength(4);
    expect(l[1]).toMatch(row(['2', 'SEV1', 'triggered', 'Billing', 'Ada Lovelace', age, 'Checkout down']));
    expect(l[2]).toMatch(row(['1', 'SEV1', 'triggered', 'Billing', 'ann', age, 'Payments failing']));
    expect(l[3]).toMatch(row(['3', 'SEV3', 'triggered', 'Search', 'Cy Young', age, 'Slow queries']));
  });

  it('filters by --service', async () => {
    const { code, out } = await run('incidents', 'list', '--service', 'billing');
    expect(code).toBe(0);
    expect(lines(out).slice(1).map((x) => x.split(/\s+/)[0])).toEqual(['2', '1']);
  });

  it('filters by --status resolved and all', async () => {
    const resolved = await run('incidents', 'list', '--status', 'resolved');
    expect(resolved.code).toBe(0);
    expect(lines(resolved.out)).toHaveLength(2);
    expect(resolved.out).toContain('Stale index');
    const all = await run('incidents', 'list', '--status', 'all');
    expect(all.code).toBe(0);
    expect(lines(all.out)).toHaveLength(5);
  });

  it('prints JSON with --json', async () => {
    const { code, out } = await run('incidents', 'list', '--json');
    expect(code).toBe(0);
    expect((JSON.parse(out) as { id: number }[]).map((i) => i.id)).toEqual([2, 1, 3]);
  });

  it('shows an incident with its timeline and escalation', async () => {
    const { code, out, err } = await run('incidents', 'show', String(ids.search3));
    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toBe(
      '#3 Slow queries\n' +
        'Severity      SEV3\n' +
        'Status        triggered\n' +
        'Service       Search\n' +
        'Responder      Cy Young\n' +
        'Owner         -\n' +
        'Created       2026-01-06 00:00:00Z\n' +
        'Acknowledged  -\n' +
        'Acknowledged by -\n' +
        'Resolved      -\n' +
        '\n' +
        'Timeline\n' +
        '  2026-01-06 01:00:00Z  escalation  -  Escalated from Bob Barker to Cy Young after 15 minutes without acknowledgement\n' +
        '\n' +
        'Escalations\n' +
        '  2026-01-06 01:00:00Z  Bob Barker -> Cy Young <cy@example.com>\n',
    );
  });

  it('acks, refuses a second ack, resolves, and refuses an unacked SEV1', async () => {
    const id = String(ids.acked);
    expect(await run('incidents', 'ack', id)).toEqual({
      code: 0,
      out: '#1 acknowledged — Payments failing\n',
      err: '',
    });
    expect(await run('incidents', 'ack', id)).toEqual({
      code: 1,
      out: '',
      err: 'error: incident already acknowledged\n',
    });
    expect(await run('incidents', 'resolve', id)).toEqual({
      code: 0,
      out: '#1 resolved — Payments failing\n',
      err: '',
    });
    expect(await run('incidents', 'resolve', String(ids.unacked))).toEqual({
      code: 1,
      out: '',
      err: 'error: cannot resolve a triggered SEV1 incident (only SEV4 may skip acknowledge)\n',
    });
  });

  it('adds a note that then shows in the timeline', async () => {
    const id = String(ids.acked);
    const added = await run('incidents', 'note', id, '--author', 'ann', 'disk is full');
    expect(added.code).toBe(0);
    expect(added.out).toMatch(/^added note to #1\ntime \d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ\n$/);
    const shown = await run('incidents', 'show', id);
    expect(shown.code).toBe(0);
    expect(shown.out).toMatch(/\n {2}\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ {2}note {2}ann {2}disk is full\n/);
    expect(shown.out).toContain('Status        resolved');
  });

  it('shows who is on call, and fails for a service without a rotation', async () => {
    expect(await run('oncall', 'billing')).toEqual({
      code: 0,
      out:
        'Service  Billing (#1)\n' +
        'On call  Ada Lovelace ada@example.com\n' +
        'Shift    2026-01-05 00:00:00Z -> 2026-01-12 00:00:00Z\n',
      err: '',
    });
    expect(await run('oncall', 'docs')).toEqual({
      code: 1,
      out: '',
      err: 'error: Docs: no rotation for service 3\n',
    });
    expect(await run('oncall', 'nope')).toEqual({
      code: 2,
      out: '',
      err: 'error: unknown service "nope"; available: Billing, Search, Docs\n',
    });
  });

  it('shows SLO status for all services and for one', async () => {
    const all = await run('slo');
    expect(all.code).toBe(0);
    expect(lines(all.out)).toHaveLength(4);
    expect(all.out).toMatch(/^SERVICE +TARGET +AVAILABILITY +BUDGET LEFT +BURN 1H +BURN 6H +ALERT\n/);
    const one = await run('slo', 'billing');
    expect(one.code).toBe(0);
    expect(one.out).toContain('Service       Billing (#1)\n');
    expect(one.out).toMatch(/\nAlert         (none|OPEN since .*)\n$/);
    expect((await run('slo', 'nope')).code).toBe(1);
  });

  it('creates, lists, finds overlaps and cancels a maintenance window', async () => {
    const created = await run('maintenance', 'create', 'billing', '--title', 'DB upgrade', '--start', '2026-01-07T02:00:00Z', '--end', '2026-01-07T03:00:00Z');
    expect(created.code).toBe(0);
    const listed = await run('maintenance', 'list', 'billing');
    expect(listed.code).toBe(0);
    expect(listed.out).toMatch(/\n1 +Billing +DB upgrade .* scheduled\n$/);
    const overlaps = await run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08');
    expect(overlaps.code).toBe(0);
    expect(overlaps.out).toMatch(/\n1 +Billing +DB upgrade .* scheduled\n$/);
    const noOverlaps = await run('maintenance', 'overlaps', '--from', '2026-01-05', '--to', '2026-01-06');
    expect(noOverlaps.code).toBe(0);
    expect(noOverlaps.out).toBe('no overlapping maintenance windows\n');
    expect(await run('maintenance', 'cancel', '1', '--yes')).toEqual({ code: 0, out: 'canceled maintenance window 1: DB upgrade\n', err: '' });
    const afterCancel = await run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08');
    expect(afterCancel.code).toBe(0);
    expect(afterCancel.out).toBe('no overlapping maintenance windows\n');
    const again = await run('maintenance', 'cancel', '1', '--yes');
    expect(again.code).toBe(1);
    expect(again.err).toContain('cannot be canceled');
  });

  it('adds, lists and removes channels without exposing the Slack URL', async () => {
    const url = 'https://hooks.slack.com/services/T0/B0/SECRETX';
    const email = await run('channels', 'add', '--team', 'docs', '--kind', 'email', '--address', 'docs@example.com');
    expect(email.code).toBe(0);
    const slack = await run('channels', 'add', '--team', 'docs', '--kind', 'slack', '--webhook-url', url, '--name', '#docs');
    expect(slack.code).toBe(0);
    const listed = await run('channels', 'list', '--team', 'docs');
    expect(listed.out).toContain('docs@example.com');
    expect(listed.out).toContain('(webhook set)');
    expect(email.out + slack.out + listed.out + (await run('channels', 'list', '--team', 'docs', '--json')).out).not.toContain('SECRETX');
    expect((await run('channels', 'add', '--team', 'nope', '--kind', 'email', '--address', 'a@b.co')).err).toBe('error: team nope not found\n');
    expect(await run('channels', 'remove', '--team', 'docs', '1')).toEqual({ code: 0, out: 'removed channel 1\n', err: '' });
    expect((await run('channels', 'remove', '--team', 'docs', '1')).code).toBe(1);
  });

  it('sets tags and lists by repeated --tag', async () => {
    const id = String(ids.search3);
    expect(await run('incidents', 'tag', id, 'db', 'prod')).toEqual({ code: 0, out: `#${id} tags: db, prod\n`, err: '' });
    const both = await run('incidents', 'list', '--tag', 'db', '--tag', 'prod', '--json');
    expect(JSON.parse(both.out).map((i: { id: number }) => i.id)).toEqual([ids.search3]);
    expect(JSON.parse((await run('incidents', 'list', '--tag', 'db', '--tag', 'nope', '--json')).out)).toEqual([]);
    expect((await run('incidents', 'tag', id, '--clear')).out).toBe(`#${id} tags: (none)\n`);
    expect((await run('incidents', 'tag', id, 'Bad')).code).toBe(1);
  });
});

describe('e2e: slo --alerts against the real app', () => {
  it('lists budget alerts newest first with the keys the API sends', async () => {
    const db = openDb(':memory:');
    const app = createApp(db, { now: () => NOW, secretKey: TEST_KEY });
    const res = await app.request('/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Billing', owner_team: 'payments' }),
    });
    const { id } = (await res.json()) as { id: number };
    const insert = db.prepare(
      'INSERT INTO budget_alerts (service_id, triggered_at, resolved_at, burn_rate_1h, threshold) VALUES (?, ?, ?, ?, ?)',
    );
    insert.run(id, '2026-01-04T10:00:00.000Z', '2026-01-04T11:15:00.000Z', 15.5, 14.4);
    insert.run(id, '2026-01-05T20:00:00.000Z', null, 20, 14.4);
    const run = async (...argv: string[]) => {
      let out = '';
      let err = '';
      const code = await main([...argv, '--url', BASE], {}, {
        fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
          app.fetch(new Request(input, init))) as typeof fetch,
        out: (s) => (out += s),
        err: (s) => (err += s),
      });
      return { code, out, err };
    };

    const json = await run('slo', 'billing', '--alerts', '--json');
    expect(json.code).toBe(0);
    const alerts = JSON.parse(json.out) as Record<string, unknown>[];
    expect(alerts.map((a) => Object.keys(a).sort())).toEqual([
      ['burn_rate_1h', 'id', 'resolved_at', 'service_id', 'threshold', 'triggered_at'],
      ['burn_rate_1h', 'id', 'resolved_at', 'service_id', 'threshold', 'triggered_at'],
    ]);
    expect(await run('slo', 'billing', '--alerts')).toEqual({
      code: 0,
      out:
        'ID  TRIGGERED             RESOLVED              BURN 1H  THRESHOLD\n' +
        '2   2026-01-05 20:00:00Z  open                  20.00x   14.40x\n' +
        '1   2026-01-04 10:00:00Z  2026-01-04 11:15:00Z  15.50x   14.40x\n',
      err: '',
    });
  });
});
