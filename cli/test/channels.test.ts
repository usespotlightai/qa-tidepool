import { describe, expect, it } from 'vitest';
import { channelsCommand } from '../src/commands/channels.js';
import { main } from '../src/main.js';

const SECRET = 'https://hooks.slack.com/services/T0/B0/SECRETX';
const email = { id: 1, team: 'platform', kind: 'email', name: '', address: 'oncall@example.com', created_at: '2026-01-01T00:00:00.000Z' };
const slack = { id: 2, team: 'platform', kind: 'slack', name: '#oncall', webhook_url_set: true, created_at: '2026-01-01T00:00:00.000Z' };

function setup(opts: { reply?: () => Response; list?: unknown[]; network?: boolean } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (opts.network) throw new Error('down');
    calls.push({ method: init?.method ?? 'GET', path: url.replace('http://api', ''), ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    if (opts.reply) return opts.reply();
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (init?.method === 'POST') return new Response(JSON.stringify(JSON.parse(init.body as string).kind === 'slack' ? slack : email), { status: 201 });
    return new Response(JSON.stringify(opts.list ?? [email, slack]));
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [channelsCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, calls };
}
const fail = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status });

describe('tidepool channels list', () => {
  it('prints a table with the address or (webhook set)', async () => {
    const { run, calls } = setup();
    expect(await run('channels', 'list', '--team', 'platform')).toEqual({
      code: 0,
      out:
        'ID  KIND   NAME     TARGET\n' +
        '1   email           oncall@example.com\n' +
        '2   slack  #oncall  (webhook set)\n',
      err: '',
    });
    expect(calls).toEqual([{ method: 'GET', path: '/teams/platform/channels' }]);
  });

  it('URL-encodes the team', async () => {
    const { run, calls } = setup();
    await run('channels', 'list', '--team', 'platform ops/1');
    expect(calls[0]?.path).toBe('/teams/platform%20ops%2F1/channels');
  });

  it('says no channels, and --json prints the raw array', async () => {
    const { run } = setup({ list: [] });
    expect(await run('channels', 'list', '--team', 't')).toEqual({ code: 0, out: 'no channels for team t; add one with tidepool channels add\n', err: '' });
    expect((await run('channels', 'list', '--team', 't', '--json')).out).toBe('[]\n');
  });

  it('requires --team (exit 2, no request)', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'list');
    expect(r.code).toBe(2);
    expect(r.err).toContain('missing --team');
    expect(calls).toEqual([]);
  });

  it('rejects an unknown option and reports a network failure', async () => {
    expect((await setup().run('channels', 'list', '--team', 't', '--kind', 'email')).code).toBe(2);
    const r = await setup({ network: true }).run('channels', 'list', '--team', 't');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot reach');
  });
});

describe('tidepool channels add', () => {
  it('posts the email body', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'add', '--team', 'platform', '--kind', 'email', '--address', 'oncall@example.com');
    expect(r.code).toBe(0);
    expect(r.out).toContain('oncall@example.com');
    expect(calls).toEqual([{ method: 'POST', path: '/teams/platform/channels', body: { kind: 'email', address: 'oncall@example.com' } }]);
  });

  it('posts the slack body and never prints the URL', async () => {
    for (const extra of [[], ['--json']]) {
      const { run, calls } = setup();
      const r = await run('channels', 'add', '--team', 'platform', '--kind', 'slack', '--webhook-url', SECRET, '--name', '#oncall', ...extra);
      expect(r.code).toBe(0);
      expect(calls[0]?.body).toEqual({ kind: 'slack', webhook_url: SECRET, name: '#oncall' });
      expect(r.out + r.err).not.toContain('SECRETX');
      expect(r.out).toContain('#oncall');
    }
  });

  it.each([
    [['--kind', 'slack', '--webhook-url', SECRET, '--address', 'a@b.co']],
    [['--kind', 'email', '--address', 'a@b.co', '--webhook-url', SECRET]],
    [['--kind', 'email']],
    [['--kind', 'slack']],
    [['--webhook-url', SECRET]],
    [['--kind', 'sms', '--webhook-url', SECRET]],
    [['--kind', 'slack', '--webhook-url', SECRET, '--bogus', 'x']],
  ])('usage error, no request, no secret: %j', async (args) => {
    const { run, calls } = setup();
    const r = await run('channels', 'add', '--team', 'platform', ...args);
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
    expect(r.out + r.err).not.toContain('SECRETX');
  });

  it('surfaces a 404 on list as error: with exit 1', async () => {
    const r = await setup({ reply: fail(404, 'team p not found') }).run('channels', 'list', '--team', 'p');
    expect(r).toEqual({ code: 1, out: '', err: 'error: team p not found\n' });
  });

  it('surfaces API 400 and 404 as error: with exit 1, redacting an echoed URL', async () => {
    const bad = await setup({ reply: fail(400, `webhook_url ${SECRET} must be https`) }).run('channels', 'add', '--team', 'p', '--kind', 'slack', '--webhook-url', SECRET);
    expect(bad.code).toBe(1);
    expect(bad.err).toBe('error: webhook_url <redacted> must be https\n');
    const nf = await setup({ reply: fail(404, 'team p not found') }).run('channels', 'add', '--team', 'p', '--kind', 'email', '--address', 'a@b.co');
    expect(nf).toEqual({ code: 1, out: '', err: 'error: team p not found\n' });
  });
});

describe('tidepool channels remove', () => {
  it('prints the removed id; a 204 is not invalid JSON', async () => {
    const { run, calls } = setup();
    expect(await run('channels', 'remove', '--team', 'platform', '2')).toEqual({ code: 0, out: 'removed channel 2\n', err: '' });
    expect(calls).toEqual([{ method: 'DELETE', path: '/teams/platform/channels/2' }]);
    expect((await run('channels', 'remove', '--team', 'platform', '2', '--json')).out).toBe('{\n  "id": 2\n}\n');
  });

  it('404 exits 1', async () => {
    const r = await setup({ reply: fail(404, 'channel 9 not found') }).run('channels', 'remove', '--team', 't', '9');
    expect(r).toEqual({ code: 1, out: '', err: 'error: channel 9 not found\n' });
  });

  it.each([[['--team', 't']], [['--team', 't', 'x']], [['--team', 't', '0']], [['2']]])('usage error: %j', async (args) => {
    const { run, calls } = setup();
    expect((await run('channels', 'remove', ...args)).code).toBe(2);
    expect(calls).toEqual([]);
  });
});
