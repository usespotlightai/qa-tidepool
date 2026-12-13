import { describe, expect, it } from 'vitest';
import { channelsCommand } from '../src/commands/channels.js';
import { main } from '../src/main.js';

const SECRET = 'https://hooks.slack.com/services/T0/B0/SECRETX';
const email = { id: 1, team: 'platform', kind: 'email', name: '', address: 'oncall@example.com', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
const slack = { id: 2, team: 'platform', kind: 'slack', name: '#oncall', webhook_url_set: true, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };

function setup(opts: { reply?: () => Response; list?: unknown[]; network?: boolean } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (opts.network) throw new Error('down');
    calls.push({ method: init?.method ?? 'GET', path: url.replace('http://api', ''), ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    if (opts.reply) return opts.reply();
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (init?.method === 'POST') return new Response(JSON.stringify(JSON.parse(init.body as string).kind === 'slack' ? slack : email), { status: 201 });
    if (init?.method === 'PATCH') {
      const body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ ...email, name: body.name, id: 1 }), { status: 200 });
    }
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

  it('reports a network failure', async () => {
    const r = await setup({ network: true }).run('channels', 'list', '--team', 't');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot reach');
  });

  it('--kind slack calls GET with query string', async () => {
    const { run, calls } = setup({ list: [slack] });
    expect(await run('channels', 'list', '--team', 'platform', '--kind', 'slack')).toEqual({
      code: 0,
      out:
        'ID  KIND   NAME     TARGET\n' +
        '2   slack  #oncall  (webhook set)\n',
      err: '',
    });
    expect(calls).toEqual([{ method: 'GET', path: '/teams/platform/channels?kind=slack' }]);
  });

  it('--kind email calls GET with query string', async () => {
    const { run, calls } = setup({ list: [email] });
    expect(await run('channels', 'list', '--team', 'platform', '--kind', 'email')).toEqual({
      code: 0,
      out:
        'ID  KIND   NAME  TARGET\n' +
        '1   email        oncall@example.com\n',
      err: '',
    });
    expect(calls).toEqual([{ method: 'GET', path: '/teams/platform/channels?kind=email' }]);
  });

  it('no --kind leaves the path without query string', async () => {
    const { run, calls } = setup();
    await run('channels', 'list', '--team', 'platform');
    expect(calls).toEqual([{ method: 'GET', path: '/teams/platform/channels' }]);
  });

  it('rejects --kind sms (exit 2, no request)', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'list', '--team', 't', '--kind', 'sms');
    expect(r.code).toBe(2);
    expect(r.err).toContain('kind');
    expect(calls).toEqual([]);
  });

  it('rejects --kind with empty string (exit 2, no request)', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'list', '--team', 't', '--kind', '');
    expect(r.code).toBe(2);
    expect(r.err).toContain('kind');
    expect(calls).toEqual([]);
  });

  it('--kind with empty result gives kind-specific message', async () => {
    const { run } = setup({ list: [] });
    const r = await run('channels', 'list', '--team', 't', '--kind', 'email');
    expect(r.out).toBe('no email channels for team t; add one with tidepool channels add\n');
    expect((await setup({ list: [] }).run('channels', 'list', '--team', 't', '--kind', 'slack')).out).toBe('no slack channels for team t; add one with tidepool channels add\n');
  });

  it('--kind works with --json', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'list', '--team', 'platform', '--kind', 'slack', '--json');
    expect(r.code).toBe(0);
    expect(r.out).toContain('"id": 2');
    expect(calls).toEqual([{ method: 'GET', path: '/teams/platform/channels?kind=slack' }]);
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

describe('tidepool channels rename', () => {
  it('prints renamed message on success', async () => {
    const { run, calls } = setup();
    expect(await run('channels', 'rename', '--team', 'platform', '1', 'pager')).toEqual({ code: 0, out: 'renamed channel 1 to pager\n', err: '' });
    expect(calls).toEqual([{ method: 'PATCH', path: '/teams/platform/channels/1', body: { name: 'pager' } }]);
  });

  it('joins multiple words into the name', async () => {
    const { run, calls } = setup();
    expect(await run('channels', 'rename', '--team', 'platform', '1', 'a', 'b', 'c')).toEqual({ code: 0, out: 'renamed channel 1 to a b c\n', err: '' });
    expect(calls).toEqual([{ method: 'PATCH', path: '/teams/platform/channels/1', body: { name: 'a b c' } }]);
  });

  it('--json prints the updated channel', async () => {
    const { run, calls } = setup();
    const r = await run('channels', 'rename', '--team', 'platform', '1', 'pager', '--json');
    expect(r.code).toBe(0);
    expect(r.out).toContain('"name": "pager"');
    expect(calls).toEqual([{ method: 'PATCH', path: '/teams/platform/channels/1', body: { name: 'pager' } }]);
  });

  it('URL-encodes the team', async () => {
    const { run, calls } = setup();
    await run('channels', 'rename', '--team', 'platform ops/1', '1', 'pager');
    expect(calls[0]?.path).toBe('/teams/platform%20ops%2F1/channels/1');
  });

  it('404 exits 1', async () => {
    const r = await setup({ reply: fail(404, 'channel 9 not found') }).run('channels', 'rename', '--team', 't', '9', 'pager');
    expect(r).toEqual({ code: 1, out: '', err: 'error: channel 9 not found\n' });
  });

  it('409 conflict exits 1', async () => {
    const r = await setup({ reply: fail(409, 'channel name already in use') }).run('channels', 'rename', '--team', 't', '1', 'taken');
    expect(r).toEqual({ code: 1, out: '', err: 'error: channel name already in use (HTTP 409)\n' });
  });

  it('400 bad name exits 1', async () => {
    const r = await setup({ reply: fail(400, 'name must be 1-64 characters') }).run('channels', 'rename', '--team', 't', '1', '');
    expect(r).toEqual({ code: 1, out: '', err: 'error: name must be 1-64 characters\n' });
  });

  it.each([
    [['--team', 't']], // missing id and name
    [['--team', 't', '1']], // missing name
    [['--team', 't', '0', 'name']], // invalid id
    [['--team', 't', 'x', 'name']], // invalid id
    [['1', 'name']], // missing --team
    [['--team', 't', '1', 'name', '--name', 'x']], // unknown option
  ])('usage error: %j', async (args) => {
    const { run, calls } = setup();
    expect((await run('channels', 'rename', ...args)).code).toBe(2);
    expect(calls).toEqual([]);
  });
});
