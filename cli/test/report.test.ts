import { describe, expect, it } from 'vitest';
import { compactDuration, reportCommand } from '../src/commands/report.js';
import { main } from '../src/main.js';

const sev = (a: number, b: number, c: number, d: number) => ({ SEV1: a, SEV2: b, SEV3: c, SEV4: d });
const report = {
  from: '2026-01-01T00:00:00.000Z',
  to: '2026-01-07T23:59:59.999Z',
  team: null,
  response_times: {
    services: [
      {
        service_id: 1,
        service_name: 'Billing',
        owner_team: 't',
        incident_count: 3,
        mtta: { count: 3, median_seconds: 750, p90_seconds: 3900 },
        mttr: { count: 2, median_seconds: null, p90_seconds: null },
      },
    ],
    teams: [],
  },
  volume: { weeks: [{ week_start: '2025-12-29', total: 3, by_severity: sev(1, 0, 2, 0) }] },
  slo: [
    { service_id: 1, service_name: 'Billing', owner_team: 't', slo_target: 99.9, availability_percent: 99.912, budget_remaining_seconds: 2364 },
    { service_id: 2, service_name: 'search', owner_team: 't', slo_target: 99.9, availability_percent: 99.5, budget_remaining_seconds: -1408 },
  ],
  action_items: {
    open_count: 2,
    overdue_count: 1,
    items: [
      { id: 4, title: 'Add alert', owner_email: 'a@x.io', due_date: '2026-01-02', overdue: true, incident_id: 1, service_id: 1, service_name: 'Billing' },
      { id: 5, title: 'Docs', owner_email: null, due_date: '2026-02-01', overdue: false, incident_id: 1, service_id: 1, service_name: 'Billing' },
    ],
  },
};
const empty = {
  ...report,
  team: 'core',
  response_times: { services: [], teams: [] },
  volume: { weeks: [] },
  slo: [],
  action_items: { open_count: 0, overdue_count: 0, items: [] },
};

const services = [
  { id: 1, name: 'Billing' },
  { id: 2, name: 'Search' },
  { id: 3, name: 'search' },
];

function setup(res: () => Response | Promise<Response> = () => new Response(JSON.stringify(report))) {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(url.replace('http://api', ''));
    if (url.startsWith('http://api/services')) return new Response(JSON.stringify(services));
    return res();
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const run = async (...argv: string[]) => {
    out = '';
    err = '';
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [reportCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, urls };
}

describe('compactDuration', () => {
  it.each([
    [null, '-'],
    [0, '0s'],
    [45, '45s'],
    [750, '12m30s'],
    [60, '1m'],
    [3900, '1h5m'],
    [3600, '1h'],
    [183600, '2d3h'],
  ])('%s -> %s', (s, want) => expect(compactDuration(s)).toBe(want));
});

describe('tidepool report', () => {
  it('prints the sections', async () => {
    const { run, urls } = setup();
    expect(await run('report')).toEqual({
      code: 0,
      out:
        'Weekly report 2026-01-01 00:00:00Z .. 2026-01-07 23:59:59Z\n' +
        '\n' +
        'Response times\n' +
        'SERVICE  INCIDENTS  MTTA MEDIAN  MTTA P90  MTTR MEDIAN  MTTR P90\n' +
        'Billing  3          12m30s       1h5m      -            -\n' +
        '\n' +
        'Weekly volume\n' +
        'WEEK        SEV1  SEV2  SEV3  SEV4  TOTAL\n' +
        '2025-12-29  1     0     2     0     3\n' +
        '\n' +
        'SLO budget (current 30 days)\n' +
        'SERVICE  AVAILABILITY  BUDGET LEFT\n' +
        'Billing  99.912%       39m 24s\n' +
        'search   99.500%       over by 23m 28s\n' +
        '\n' +
        'Open action items\n' +
        '2 open, 1 overdue\n' +
        '#4 Add alert  due 2026-01-02  owner a@x.io  OVERDUE\n' +
        '#5 Docs  due 2026-02-01  owner -\n',
      err: '',
    });
    expect(urls).toEqual(['/reports/weekly']);
  });

  it('says so for empty sections and shows the team', async () => {
    const r = await setup(() => new Response(JSON.stringify(empty))).run('report', '--team', 'core');
    expect(r.out).toContain('Team: core\n');
    expect(r.out).toContain('Response times\nno incidents in range\n');
    expect(r.out).toContain('Weekly volume\nno data\n');
    expect(r.out).toContain('(current 30 days)\nno services\n');
    expect(r.out).toContain('Open action items\nnone\n');
  });

  it('sends date-only and ISO flags normalised', async () => {
    const { run, urls } = setup();
    await run('report', '--from', '2026-01-01', '--to', '2026-01-07', '--team', 'core');
    await run('report', '--from', '2026-01-01T02:00:00+02:00');
    expect(urls).toEqual([
      '/reports/weekly?from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-07T23%3A59%3A59.999Z&team=core',
      '/reports/weekly?from=2026-01-01T00%3A00%3A00.000Z',
    ]);
  });

  it('--include-loadtest asks the API for load-test services', async () => {
    const { run, urls } = setup();
    await run('report', '--include-loadtest');
    await run('report', '--from', '2026-01-01', '--team', 'core', '--include-loadtest');
    expect(urls).toEqual([
      '/reports/weekly?include_loadtest=true',
      '/reports/weekly?from=2026-01-01T00%3A00%3A00.000Z&team=core&include_loadtest=true',
    ]);
  });

  it('--week sends the ISO week unchanged', async () => {
    const { run, urls } = setup();
    await run('report', '--week', '2026-W49');
    await run('report', '--week', '2026-W49', '--team', 'core', '--include-loadtest');
    expect(urls).toEqual([
      '/reports/weekly?week=2026-W49',
      '/reports/weekly?week=2026-W49&team=core&include_loadtest=true',
    ]);
  });

  it('--json prints the response unchanged', async () => {
    expect((await setup().run('report', '--json')).out).toBe(JSON.stringify(report, null, 2) + '\n');
  });

  it.each([
    [['--from', 'nope'], '--from'],
    [['--to', '2026-13-45'], '--to'],
    [['--from', '2026-02-01', '--to', '2026-01-01'], '--from must not be after --to'],
    [['--team', ' '], '--team'],
    [['--week', '2026-W49', '--from', '2026-01-01'], '--week cannot be combined'],
    [['--week', '2026-W49', '--to', '2026-01-07'], '--week cannot be combined'],
    [['--week', '2026-W49', '--from', '2026-01-01', '--to', '2026-01-07'], '--week cannot be combined'],
    [['--week', ' '], '--week must not be empty'],
    [['--include-loadtest=false'], 'include-loadtest'],
    [['--bogus'], 'bogus'],
    [['extra'], 'extra'],
  ])('usage error for %j', async (args, msg) => {
    const { run, urls } = setup();
    const r = await run('report', ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(msg);
    expect(urls).toEqual([]);
  });

  it.each([
    [() => new Response(JSON.stringify({ error: 'bad' }), { status: 400 })],
    [() => new Response('{}', { status: 500 })],
    [() => Promise.reject(new Error('down'))],
  ])('exits 1 on API failure', async (res) => {
    const r = await setup(res as () => Response).run('report');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^error: /);
  });

  it('--service resolves a name case-insensitively and sends service_id', async () => {
    const { run, urls } = setup();
    expect((await run('report', '--service', 'billing')).code).toBe(0);
    expect(urls).toEqual(['/services', '/reports/weekly?service_id=1']);
  });

  it('--service with digits is an id, and combines with the other filters in order', async () => {
    const { run, urls } = setup();
    expect((await run('report', '--week', '2026-W01', '--team', 'core', '--service', '2', '--include-loadtest')).code).toBe(0);
    expect(urls[1]).toBe('/reports/weekly?week=2026-W01&team=core&service_id=2&include_loadtest=true');
  });

  it('--service unknown is a usage error and makes no report request', async () => {
    const { run, urls } = setup();
    const r = await run('report', '--service', 'nope');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown service "nope"; available: Billing, Search, search');
    expect(urls).toEqual(['/services']);
  });

  it('--service with an ambiguous name exits 2', async () => {
    const { run, urls } = setup();
    const r = await run('report', '--service', 'SEARCH');
    expect(r.code).toBe(2);
    expect(r.err).toContain('ambiguous service');
    expect(urls).toEqual(['/services']);
  });

  it('--service blank exits 2 with no request', async () => {
    const { run, urls } = setup();
    const r = await run('report', '--service', ' ');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--service must not be empty');
    expect(urls).toEqual([]);
  });
});
