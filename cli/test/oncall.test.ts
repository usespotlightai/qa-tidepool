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

function setup(onCallRes: () => Response = () => new Response(JSON.stringify(onCall))) {
  const urls: string[] = [];
  const f = (async (url: string) => {
    const path = url.replace('http://api', '');
    urls.push(path);
    if (path === '/services') return new Response(JSON.stringify(services));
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
});
