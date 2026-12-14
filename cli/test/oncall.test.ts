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
    expect(r.err).toBe('error: boom (HTTP 500)\n');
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
      expect(r.err).toBe('error: boom (HTTP 500)\n');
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
