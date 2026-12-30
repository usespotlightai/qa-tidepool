import { describe, expect, it } from 'vitest';
import { oncallCommand } from '../src/commands/oncall.js';
import { main } from '../src/main.js';

const services = [
  { id: 1, name: 'Billing', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 2, name: 'search', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
];
const onCall = {
  service_id: 1,
  person: { id: 7, name: 'Ada Lovelace', email: 'ada@example.com' },
  shift_start: '2026-01-05',
  shift_end: '2026-01-12',
};

const next = { team: 'platform', person: 'Grace', week_start: '2026-01-12', week_end: '2026-01-19' };

const all = [
  { team: 'platform', person: 'Grace', week_start: '2026-01-05', week_end: '2026-01-12' },
  { team: 'payments-core', person: 'Ada Lovelace', week_start: '2026-01-05', week_end: '2026-01-12' },
];

function setup(
  onCallRes: () => Response = () => new Response(JSON.stringify(onCall)),
  nextRes: (path: string) => Response = () => new Response(JSON.stringify(next)),
  allRes: () => Response = () => new Response(JSON.stringify(all)),
) {
  const urls: string[] = [];
  const f = (async (url: string) => {
    const path = url.replace('http://api', '');
    urls.push(path);
    if (path === '/services') return new Response(JSON.stringify(services));
    if (path === '/oncall') return allRes();
    if (path.startsWith('/oncall/')) return nextRes(path);
    if (path === '/services/1/on-call') return onCallRes();
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const run = async (...argv: string[]) => {
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [oncallCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, urls };
}

const text =
  'Service  Billing (#1)\nOn call  Ada Lovelace ada@example.com\nShift    2026-01-05 00:00:00Z -> 2026-01-12 00:00:00Z\n';
const notFound = (m: string) => () => new Response(JSON.stringify({ error: m }), { status: 404 });

describe('tidepool oncall', () => {
  it('prints by name', async () => {
    const { run, urls } = setup();
    expect(await run('oncall', 'billing')).toEqual({ code: 0, out: text, err: '' });
    expect(urls.some((u) => u.startsWith('/oncall'))).toBe(false);
  });

  it('prints by id', async () => {
    expect((await setup().run('oncall', '1')).out).toBe(text);
  });

  it('--json prints the raw object', async () => {
    const r = await setup().run('oncall', 'Billing', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(onCall);
  });

  it.each(['no rotation for service', 'rotation has not started'])('maps 404 "%s"', async (m) => {
    const r = await setup(notFound(m)).run('oncall', 'Billing');
    expect(r).toEqual({ code: 1, out: '', err: `error: Billing: ${m}\n` });
  });

  it('unknown service is a usage error and skips on-call', async () => {
    const { run, urls } = setup();
    const r = await run('oncall', 'nope');
    expect(r.code).toBe(2);
    expect(r.err).toContain('available: Billing, search');
    expect(urls).toEqual(['/services']);
  });

  it('missing arg is a usage error', async () => {
    const r = await setup().run('oncall');
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: tidepool oncall');
  });

  it('a 500 exits 1', async () => {
    const r = await setup(() => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })).run('oncall', '1');
    expect(r.code).toBe(1);
    expect(r.err).toBe('error: boom (HTTP 500)\nhint: the API failed; check its health with curl http://api/healthz and retry; see RUNBOOK\n');
  });

  describe('--all', () => {
    it('prints a table with shift end in UTC', async () => {
      const { run, urls } = setup();
      expect(await run('oncall', '--all')).toEqual({
        code: 0,
        out:
          'TEAM           ON CALL       SHIFT END\n' +
          'platform       Grace         2026-01-12 00:00:00Z\n' +
          'payments-core  Ada Lovelace  2026-01-12 00:00:00Z\n',
        err: '',
      });
      expect(urls).toEqual(['/oncall']);
    });

    it('shows shift end in --tz', async () => {
      const r = await setup().run('oncall', '--all', '--tz', 'Europe/Berlin');
      expect(r.out).toContain('2026-01-12 01:00:00 CET');
    });

    it('--json prints the raw array', async () => {
      expect(JSON.parse((await setup().run('oncall', '--all', '--json')).out)).toEqual(all);
    });

    it('empty list prints a message, or [] with --json', async () => {
      const empty = () => setup(undefined, undefined, () => new Response('[]'));
      expect(await empty().run('oncall', '--all')).toEqual({ code: 0, out: 'No on-call rotations.\n', err: '' });
      expect(JSON.parse((await empty().run('oncall', '--all', '--json')).out)).toEqual([]);
    });

    it.each([['billing'], ['next', 'platform']])('with %s is a usage error and makes no request', async (...args) => {
      const { run, urls } = setup();
      expect((await run('oncall', '--all', ...args)).code).toBe(2);
      expect(urls).toEqual([]);
    });

    it('a 500 exits 1', async () => {
      const r = await setup(undefined, undefined, () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })).run('oncall', '--all');
      expect(r.code).toBe(1);
      expect(r.err).toBe('error: boom (HTTP 500)\nhint: the API failed; check its health with curl http://api/healthz and retry; see RUNBOOK\n');
    });
  });

  describe('next <team>', () => {
    it('prints the next shift in UTC', async () => {
      const { run, urls } = setup();
      expect(await run('oncall', 'next', 'platform')).toEqual({
        code: 0,
        out: 'Team     platform\nNext     Grace\nShift    2026-01-12 00:00:00Z -> 2026-01-19 00:00:00Z\n',
        err: '',
      });
      expect(urls).toEqual(['/oncall/platform/next']);
    });

    it('shows the shift in --tz', async () => {
      const r = await setup().run('oncall', 'next', 'platform', '--tz', 'Europe/Berlin');
      expect(r.code).toBe(0);
      expect(r.out).toContain('Shift    2026-01-12 01:00:00 CET -> 2026-01-19 01:00:00 CET');
    });

    it('--json prints the raw object', async () => {
      const r = await setup().run('oncall', 'next', 'platform', '--json');
      expect(JSON.parse(r.out)).toEqual(next);
    });

    it('URL-encodes the team', async () => {
      const { run, urls } = setup();
      await run('oncall', 'next', 'a b/c');
      expect(urls).toEqual(['/oncall/a%20b%2Fc/next']);
    });

    it.each(['no rotation for team', 'rotation has not started'])('maps 404 "%s"', async (m) => {
      const r = await setup(undefined, () => notFound(m)()).run('oncall', 'next', 'platform');
      expect(r).toEqual({ code: 1, out: '', err: `error: platform: ${m}\n` });
    });

    it('missing or extra team args are usage errors', async () => {
      const { run, urls } = setup();
      expect((await run('oncall', 'next')).code).toBe(2);
      expect((await run('oncall', 'next', 'a', 'b')).code).toBe(2);
      expect(urls).toEqual([]);
    });
  });
});

describe('tidepool oncall set <team>', () => {
  const saved = { team: 'platform', people: ['Ada', 'Grace'], rotation_start: '2026-01-05' };

  function setupSet(res: () => Response = () => new Response(JSON.stringify(saved))) {
    const calls: { path: string; method: string | undefined; body: unknown }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({
        path: url.replace('http://api', ''),
        method: init?.method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return res();
    }) as unknown as typeof fetch;
    let out = '';
    let err = '';
    const run = async (...argv: string[]) => {
      const code = await main([...argv, '--url', 'http://api'], {}, {
        commands: [oncallCommand],
        fetch: f,
        out: (s) => (out += s),
        err: (s) => (err += s),
      });
      return { code, out, err };
    };
    return { run, calls };
  }

  it('POSTs the rotation and prints it', async () => {
    const { run, calls } = setupSet();
    expect(await run('oncall', 'set', 'platform', '--people', 'Ada,Grace', '--start', '2026-01-05')).toEqual({
      code: 0,
      out: 'Team     platform\nPeople   Ada, Grace\nStart    2026-01-05\n',
      err: '',
    });
    expect(calls).toEqual([
      { path: '/oncall/platform/rotation', method: 'POST', body: { people: ['Ada', 'Grace'], rotation_start: '2026-01-05' } },
    ]);
  });

  it('--json prints the response', async () => {
    const r = await setupSet().run('oncall', 'set', 'platform', '--people', 'Ada,Grace', '--start', '2026-01-05', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(saved);
  });

  it('accepts flags before the team and --people=value', async () => {
    const { run, calls } = setupSet();
    const r = await run('oncall', 'set', '--start=2026-01-05', '--people=Ada,Grace', 'platform');
    expect(r.code).toBe(0);
    expect(calls[0]?.path).toBe('/oncall/platform/rotation');
  });

  it('accepts the global --timeout and --tz options', async () => {
    const r = await setupSet().run('oncall', 'set', 'platform', '--people', 'Ada', '--start', '2026-01-05', '--timeout', '5s', '--tz', 'Europe/Berlin');
    expect(r.code).toBe(0);
  });

  it('URL-encodes the team', async () => {
    const { run, calls } = setupSet();
    await run('oncall', 'set', 'a b/c', '--people', 'Ada', '--start', '2026-01-05');
    expect(calls.map((c) => c.path)).toEqual(['/oncall/a%20b%2Fc/rotation']);
  });

  it('trims whitespace around names', async () => {
    const { run, calls } = setupSet();
    await run('oncall', 'set', 'platform', '--people', ' Ada , Grace ', '--start', '2026-01-05');
    expect(calls[0]?.body).toEqual({ people: ['Ada', 'Grace'], rotation_start: '2026-01-05' });
  });

  it.each([
    ['Ada,ada', 'ada'],
    ['Ada,Grace, GRACE ,Linus', 'GRACE'],
  ])('a duplicate in %s is named and nothing is sent', async (people, dup) => {
    const { run, calls } = setupSet();
    expect(await run('oncall', 'set', 'platform', '--people', people, '--start', '2026-01-05')).toEqual({
      code: 2,
      out: '',
      err: `error: duplicate person: ${dup}\n`,
    });
    expect(calls).toEqual([]);
  });

  it.each(['Ada,,Grace', 'Ada,', '', ' '])('an empty name in "%s" is a usage error', async (people) => {
    const { run, calls } = setupSet();
    const r = await run('oncall', 'set', 'platform', '--people', people, '--start', '2026-01-05');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--people has an empty name');
    expect(calls).toEqual([]);
  });

  it.each(['2026-02-30', '2026-1-5', '2026-01-05T00:00:00Z', 'tomorrow', ''])('a bad --start "%s" is reported and nothing is sent', async (start) => {
    const { run, calls } = setupSet();
    expect(await run('oncall', 'set', 'platform', '--people', 'Ada', '--start', start)).toEqual({
      code: 2,
      out: '',
      err: `error: --start must be a valid date (YYYY-MM-DD): "${start}"\n`,
    });
    expect(calls).toEqual([]);
  });

  it.each([
    [['set', '--people', 'Ada', '--start', '2026-01-05'], 'usage: tidepool oncall set'],
    [['set', 'a', 'b', '--people', 'Ada', '--start', '2026-01-05'], 'usage: tidepool oncall set'],
    [['set', 'platform', '--start', '2026-01-05'], 'missing --people'],
    [['set', 'platform', '--people', 'Ada'], 'missing --start'],
    [['set', 'platform', '--people', 'Ada', '--start', '2026-01-05', '--nope'], "Unknown option '--nope'"],
    [['set', 'platform', '--start', '2026-01-05', '--people'], "Option '--people' argument"],
  ])('%j is a usage error and makes no request', async (args, message) => {
    const { run, calls } = setupSet();
    const r = await run('oncall', ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(message);
    expect(calls).toEqual([]);
  });

  it('a 404 says the team was not found', async () => {
    const r = await setupSet(() => new Response(JSON.stringify({ error: 'team nope not found' }), { status: 404 })).run(
      'oncall', 'set', 'nope', '--people', 'Ada', '--start', '2026-01-05',
    );
    expect(r).toEqual({ code: 1, out: '', err: 'error: team nope not found\n' });
  });

  it('a 400 relays the API message', async () => {
    const r = await setupSet(() => new Response(JSON.stringify({ error: 'too many people' }), { status: 400 })).run(
      'oncall', 'set', 'platform', '--people', 'Ada', '--start', '2026-01-05',
    );
    expect(r).toEqual({ code: 1, out: '', err: 'error: too many people\n' });
  });

  it('a 500 goes to the generic handler', async () => {
    const r = await setupSet(() => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })).run(
      'oncall', 'set', 'platform', '--people', 'Ada', '--start', '2026-01-05',
    );
    expect(r).toEqual({ code: 1, out: '', err: 'error: boom (HTTP 500)\nhint: the API failed; check its health with curl http://api/healthz and retry; see RUNBOOK\n' });
  });

  it('a network failure says it cannot reach the API', async () => {
    const r = await setupSet(() => {
      throw new TypeError('fetch failed');
    }).run('oncall', 'set', 'platform', '--people', 'Ada', '--start', '2026-01-05');
    expect(r).toEqual({ code: 1, out: '', err: 'error: cannot reach http://api: fetch failed\nhint: check TIDEPOOL_URL / --url, and that the API answers: curl http://api/healthz\n' });
  });
});
