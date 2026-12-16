import { describe, expect, it } from 'vitest';
import { sloCommand } from '../src/commands/slo.js';
import { main } from '../src/main.js';

const services = [
  { id: 1, name: 'Billing', owner_team: 'platform', priority: 1, escalation_timeout_minutes: 5 },
  { id: 2, name: 'search', owner_team: 'infra', priority: 1, escalation_timeout_minutes: 5 },
];
const billing = {
  service_id: 1,
  service_name: 'Billing',
  window_days: 30,
  slo_target: 99.9,
  availability_percent: 99.912,
  error_budget: { total_seconds: 2592, used_seconds: 228, remaining_seconds: 2364 },
  burn_rate: { '1h': 0.5, '6h': 0.25 },
  alert: null,
};
const search = {
  service_id: 2,
  service_name: 'search',
  window_days: 30,
  slo_target: 99.9,
  availability_percent: 99.5,
  error_budget: { total_seconds: 2592, used_seconds: 4000, remaining_seconds: -1408 },
  burn_rate: { '1h': 20, '6h': null },
  alert: { id: 3, triggered_at: '2026-01-06T00:30:00.000Z', burn_rate_1h: 20, threshold: 14.4 },
};

// Newest first, as GET /services/:id/alerts returns them by default.
const alerts1 = [
  { id: 7, service_id: 1, triggered_at: '2026-01-06T00:30:00.000Z', resolved_at: null, burn_rate_1h: 20, threshold: 14.4 },
  { id: 4, service_id: 1, triggered_at: '2026-01-04T10:00:00.000Z', resolved_at: '2026-01-04T11:15:00.000Z', burn_rate_1h: 15.5, threshold: 14.4 },
];

function setup(opts: { all?: unknown[]; slo1?: () => Response; alerts1?: () => Response } = {}) {
  const urls: string[] = [];
  const j = (v: unknown) => new Response(JSON.stringify(v));
  const f = (async (url: string) => {
    const path = url.replace('http://api', '');
    urls.push(path);
    if (path === '/services') return j(services);
    if (path === '/slo') return j(opts.all ?? [billing, search]);
    if (path === '/slo?team=platform') return j([billing]);
    if (path === '/slo?team=infra') return j([search]);
    if (path === '/slo?team=unknown') return j([]);
    if (path === '/services/1/slo') return opts.slo1 ? opts.slo1() : j(billing);
    if (path === '/services/2/slo') return j(search);
    if (path === '/services/1/alerts') return opts.alerts1 ? opts.alerts1() : j(alerts1);
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const run = async (...argv: string[]) => {
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [sloCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, urls };
}

describe('tidepool slo', () => {
  it('prints a table of all services', async () => {
    const { run, urls } = setup();
    expect(await run('slo')).toEqual({
      code: 0,
      out:
        'SERVICE  TARGET   AVAILABILITY  BUDGET LEFT      BURN 1H  BURN 6H  ALERT\n' +
        'Billing  99.900%  99.912%       39m 24s          0.50x    0.25x\n' +
        'search   99.900%  99.500%       over by 23m 28s  20.00x   n/a      ALERT\n',
      err: '',
    });
    expect(urls).toEqual(['/slo']);
  });

  it('prints no services for an empty list', async () => {
    expect((await setup({ all: [] }).run('slo')).out).toBe('no services\n');
  });

  it('--json prints the array', async () => {
    const r = await setup().run('slo', '--json');
    expect(JSON.parse(r.out)).toEqual([billing, search]);
  });

  it.each(['billing', '1'])('prints detail for %s', async (ref) => {
    const { run, urls } = setup();
    expect(await run('slo', ref)).toEqual({
      code: 0,
      out:
        'Service       Billing (#1)\n' +
        'Target        99.900%\n' +
        'Window        30 days\n' +
        'Availability  99.912%\n' +
        'Budget        used 3m 48s of 43m 12s, remaining 39m 24s\n' +
        'Burn 1h       0.50x\n' +
        'Burn 6h       0.25x\n' +
        'Alert         none\n',
      err: '',
    });
    expect(urls).toEqual(['/services', '/services/1/slo']);
  });

  it('shows an open alert, over budget and a null burn rate', async () => {
    const r = await setup().run('slo', 'search');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Budget        over budget by 23m 28s (used 1h 06m of 43m 12s)\n');
    expect(r.out).toContain('Burn 6h       n/a\n');
    expect(r.out).toContain('Alert         OPEN since 2026-01-06 00:30:00Z (burn 1h 20.00x >= 14.40x)\n');
  });

  it('--json for one service prints the object', async () => {
    const r = await setup().run('slo', 'search', '--json');
    expect(JSON.parse(r.out)).toEqual(search);
  });

  it('unknown service exits 1 and skips the SLO call', async () => {
    const { run, urls } = setup();
    expect(await run('slo', 'nope')).toEqual({
      code: 1,
      out: '',
      err: 'error: unknown service "nope"; available: Billing, search\n',
    });
    expect(urls).toEqual(['/services']);
  });

  it('maps a 404 from the API', async () => {
    const r = await setup({ slo1: () => new Response(JSON.stringify({ error: 'service not found' }), { status: 404 }) }).run('slo', '1');
    expect(r).toEqual({ code: 1, out: '', err: 'error: Billing: service not found\n' });
  });

  it('two positionals and unknown flags are usage errors', async () => {
    const a = await setup().run('slo', 'a', 'b');
    expect(a.code).toBe(2);
    expect(a.err).toContain('usage: tidepool slo');
    const b = await setup().run('slo', '--bogus');
    expect(b.code).toBe(2);
    expect(b.err).toContain('--bogus');
  });

  it('--team filters by owner team', async () => {
    const { run, urls } = setup();
    expect(await run('slo', '--team', 'platform')).toEqual({
      code: 0,
      out:
        'SERVICE  TARGET   AVAILABILITY  BUDGET LEFT  BURN 1H  BURN 6H  ALERT\n' +
        'Billing  99.900%  99.912%       39m 24s      0.50x    0.25x\n',
      err: '',
    });
    expect(urls).toEqual(['/slo?team=platform']);
  });

  it('--team with no match prints "no services"', async () => {
    expect((await setup().run('slo', '--team', 'unknown')).out).toBe('no services\n');
  });

  it('--team --json with no match prints []', async () => {
    const r = await setup().run('slo', '--team', 'unknown', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual([]);
  });

  it('--team with empty string is a usage error', async () => {
    const r = await setup().run('slo', '--team', '');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--team must not be empty');
  });

  it('--team with whitespace is a usage error', async () => {
    const r = await setup().run('slo', '--team', '  ');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--team must not be empty');
  });

  it('--team with a service is a usage error', async () => {
    const { run, urls } = setup();
    const r = await run('slo', 'billing', '--team', 'platform');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--team cannot be used with a service');
    expect(urls).toEqual([]);
  });

  it('--team infra filters to search only', async () => {
    const r = await setup().run('slo', '--team', 'infra');
    expect(r.code).toBe(0);
    expect(r.out).toContain('search');
    expect(r.out).not.toContain('Billing');
  });
});

describe('tidepool slo <service> --alerts', () => {
  it('lists budget alerts in the order the API returns them, without fetching the SLO report', async () => {
    const { run, urls } = setup();
    expect(await run('slo', 'billing', '--alerts')).toEqual({
      code: 0,
      out:
        'ID  TRIGGERED             RESOLVED              BURN 1H  THRESHOLD\n' +
        '7   2026-01-06 00:30:00Z  open                  20.00x   14.40x\n' +
        '4   2026-01-04 10:00:00Z  2026-01-04 11:15:00Z  15.50x   14.40x\n',
      err: '',
    });
    expect(urls).toEqual(['/services', '/services/1/alerts']);
  });

  it('prints times in --tz', async () => {
    const r = await setup().run('slo', '1', '--alerts', '--tz', 'Europe/Berlin');
    expect(r.code).toBe(0);
    expect(r.out).toContain('4   2026-01-04 11:00:00 CET  2026-01-04 12:15:00 CET');
    expect(r.out).not.toMatch(/\d\dZ/);
  });

  it('prints no budget alerts for an empty list', async () => {
    const r = await setup({ alerts1: () => new Response('[]') }).run('slo', 'billing', '--alerts');
    expect(r).toEqual({ code: 0, out: 'no budget alerts\n', err: '' });
  });

  it('--json prints the API array unchanged', async () => {
    const r = await setup().run('slo', 'billing', '--alerts', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(alerts1);
  });

  it('without a service is a usage error', async () => {
    const { run, urls } = setup();
    const r = await run('slo', '--alerts');
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: tidepool slo [service] [--team <name>] [--json] [--alerts]');
    expect(urls).toEqual([]);
  });

  it('unknown service exits 1 and skips the alerts call', async () => {
    const { run, urls } = setup();
    expect(await run('slo', 'nope', '--alerts')).toEqual({
      code: 1,
      out: '',
      err: 'error: unknown service "nope"; available: Billing, search\n',
    });
    expect(urls).toEqual(['/services']);
  });

  it('maps a 404 from the alerts endpoint', async () => {
    const r = await setup({ alerts1: () => new Response(JSON.stringify({ error: 'service 1 not found' }), { status: 404 }) }).run('slo', '1', '--alerts');
    expect(r).toEqual({ code: 1, out: '', err: 'error: Billing: service 1 not found\n' });
  });
});
