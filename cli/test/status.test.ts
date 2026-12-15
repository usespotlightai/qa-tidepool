import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import { statusCommand } from '../src/commands/status.js';
import { commands } from '../src/commands.js';

const services = [
  { id: 1, name: 'Billing', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 2, name: 'search', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 3, name: 'auth', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 4, name: 'mail', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
];
const maint = (title: string, s: string, e: string) => ({ title, description: '', starts_at: s, ends_at: e });
const status = {
  generated_at: '2026-01-06T00:00:00.000Z',
  services: [
    { id: 1, name: 'Billing', status: 'operational', active_maintenance: null,
      next_maintenance: maint('DB upgrade', '2026-01-07T02:00:00.000Z', '2026-01-07T03:00:00.000Z') },
    { id: 2, name: 'search', status: 'degraded', active_maintenance: null, next_maintenance: null },
    { id: 3, name: 'auth', status: 'outage', active_maintenance: null, next_maintenance: null },
    { id: 4, name: 'mail', status: 'maintenance',
      active_maintenance: maint('Migration', '2026-01-06T00:00:00.000Z', '2026-01-06T04:00:00.000Z'),
      next_maintenance: null },
  ],
};
const uptime = {
  days: 90,
  services: [
    { id: 1, name: 'Billing', days: [{ date: '2026-01-05', uptime_percent: 100 }, { date: '2026-01-06', uptime_percent: 99 }] },
    { id: 2, name: 'search', days: [{ date: '2026-01-06', uptime_percent: 98.5 }] },
    { id: 3, name: 'auth', days: [] },
  ],
};

function setup(opts: { failStatus?: boolean } = {}) {
  const urls: string[] = [];
  const j = (v: unknown) => new Response(JSON.stringify(v));
  const f = (async (url: string) => {
    const path = url.replace('http://api', '');
    urls.push(path);
    if (path === '/services') return j(services);
    if (path === '/public/status') return opts.failStatus ? new Response('{"error":"boom"}', { status: 500 }) : j(status);
    if (path === '/public/uptime' || path.startsWith('/public/uptime?')) {
      const d = new URL(url).searchParams.get('days');
      return j(d === null ? uptime : { ...uptime, days: Number(d) });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const run = async (...argv: string[]) => {
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [statusCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, urls };
}

describe('tidepool status', () => {
  it('lists every status with maintenance and uptime average', async () => {
    const { run } = setup();
    expect(await run('status')).toEqual({
      code: 0,
      err: '',
      out:
        'SERVICE  STATUS       MAINTENANCE                             UPTIME 90D\n' +
        'Billing  operational                                          99.500%\n' +
        'search   degraded                                             98.500%\n' +
        'auth     outage                                               n/a\n' +
        'mail     maintenance  Migration (until 2026-01-06 04:00:00Z)  n/a\n',
    });
  });

  it('shows the detail view by name, case-insensitively, and by id', async () => {
    const { run } = setup();
    const byName = await run('status', 'BILLING');
    expect(byName.code).toBe(0);
    expect(byName.out).toBe(
      'Service      Billing (#1)\n' +
        'Status       operational\n' +
        'Uptime 90d   99.500%\n' +
        'Maintenance  none\n' +
        'Next         DB upgrade (2026-01-07 02:00:00Z to 2026-01-07 03:00:00Z)\n',
    );
    const { run: run2 } = setup();
    const byId = await run2('status', '4');
    expect(byId.out).toContain('Maintenance  Migration (2026-01-06 00:00:00Z to 2026-01-06 04:00:00Z)');
    expect(byId.out).toContain('Next         none');
  });

  it('exits 1 for an unknown service without fetching public data', async () => {
    const { run, urls } = setup();
    const r = await run('status', 'nope');
    expect(r.code).toBe(1);
    expect(r.err).toBe('error: unknown service "nope"; available: Billing, search, auth, mail\n');
    expect(urls).toEqual(['/services']);
  });

  it('--json prints status and uptime, exit 0 even in outage', async () => {
    const { run } = setup();
    const r = await run('status', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ status, uptime });
    const { run: run2 } = setup();
    expect(JSON.parse((await run2('status', 'auth', '--json')).out)).toEqual({ status, uptime });
  });

  it('exits 2 on usage errors', async () => {
    const { run } = setup();
    expect((await run('status', '--bogus')).code).toBe(2);
    expect((await run('status', 'a', 'b')).code).toBe(2);
  });

  it('exits 1 on an API failure', async () => {
    const { run } = setup({ failStatus: true });
    const r = await run('status');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^error: boom/);
  });

  it('is registered in the default commands', () => {
    expect(commands.map((c) => c.name)).toContain('status');
  });

  it('sends --days and labels the output with the returned window', async () => {
    const { run, urls } = setup();
    const r = await run('status', '--days', '7');
    expect(r.code).toBe(0);
    expect(r.out.split('\n')[0]).toContain('UPTIME 7D');
    expect(urls).toContain('/public/uptime?days=7');
    const detail = setup();
    const d = await detail.run('status', '--days', '7', 'Billing');
    expect(d.code).toBe(0);
    expect(d.out).toContain('Uptime 7d    99.500%');
    expect(detail.urls).toContain('/public/uptime?days=7');
  });

  it('requests the bare path and shows 90 without --days', async () => {
    const { run, urls } = setup();
    expect((await run('status')).out).toContain('UPTIME 90D');
    expect(urls).toContain('/public/uptime');
  });

  it('keeps the chosen days in --json and accepts the boundaries', async () => {
    const { run } = setup();
    const r = await run('status', '--json', '--days', '30');
    expect(JSON.parse(r.out).uptime.days).toBe(30);
    expect((await run('status', '--days', '1')).code).toBe(0);
    expect((await run('status', '--days', '90')).code).toBe(0);
  });

  it.each([['0'], ['91'], ['7.5'], ['abc'], ['-1'], ['']])('rejects --days %j with exit 2 and no request', async (v) => {
    const { run, urls } = setup();
    const r = await run('status', '--days', v);
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: tidepool status');
    expect(urls).toEqual([]);
  });

  it('rejects --days with no value', async () => {
    const { run, urls } = setup();
    expect((await run('status', '--days')).code).toBe(2);
    expect(urls).toEqual([]);
  });
});
