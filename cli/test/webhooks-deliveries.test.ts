import { describe, expect, it } from 'vitest';
import { webhooksCommand } from '../src/commands/webhooks.js';
import { main } from '../src/main.js';

const attempt = (n: number, over: Record<string, unknown> = {}) => ({
  id: n,
  attempt: n,
  started_at: '2026-01-02T03:04:05.000Z',
  duration_ms: 120,
  status_code: 200,
  error: null,
  succeeded: true,
  ...over,
});
const delivery = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  event_id: id,
  subscription_id: 3,
  status: 'succeeded',
  attempt_count: 1,
  next_attempt_at: null,
  created_at: '2026-01-02T03:04:00.000Z',
  updated_at: '2026-01-02T03:04:05.000Z',
  event: { id, type: 'incident.created', created_at: '2026-01-02T03:04:00.000Z' },
  attempts: [attempt(1)],
  ...over,
});
const failed = delivery(2, {
  status: 'failed',
  attempt_count: 2,
  event: { id: 2, type: 'budget.alert', created_at: '2026-01-02T03:00:00.000Z' },
  created_at: '2026-01-02T03:00:00.000Z',
  attempts: [
    attempt(1, { status_code: 500, succeeded: false, error: 'HTTP 500' }),
    attempt(2, { status_code: null, duration_ms: 5000, succeeded: false, error: 'timeout' }),
  ],
});
const pending = delivery(1, { status: 'pending', attempt_count: 0, attempts: [], created_at: '2026-01-02T02:00:00.000Z' });
const list = [delivery(3), failed, pending];

function setup(opts: { reply?: () => Response; network?: boolean } = {}) {
  const calls: { method: string; path: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (opts.network) throw new Error('down');
    calls.push({ method: init?.method ?? 'GET', path: url.replace('http://api', '') });
    if (opts.reply) return opts.reply();
    if (init?.method === 'POST') return new Response(JSON.stringify(delivery(42, { status: 'pending', attempts: [] })), { status: 201 });
    return new Response(JSON.stringify(list));
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const run = async (...argv: string[]) => {
    out = '';
    err = '';
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [webhooksCommand],
      now: () => NOW,
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, calls };
}
const NOW = Date.parse('2026-01-10T12:00:00.000Z');
const fail = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status });

describe('tidepool webhooks deliveries', () => {
  it('prints a table with last-attempt columns and dashes', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', 'deliveries', '3')).toEqual({
      code: 0,
      out:
        'ID  EVENT             STATUS     ATTEMPTS  CODE  DURATION  ERROR    TIME\n' +
        '3   incident.created  succeeded  1         200   120ms     -        2026-01-02 03:04:00Z\n' +
        '2   budget.alert      failed     2         -     5000ms    timeout  2026-01-02 03:00:00Z\n' +
        '1   incident.created  pending    0         -     -         -        2026-01-02 02:00:00Z\n',
      err: '',
    });
    expect(calls).toEqual([{ method: 'GET', path: '/webhooks/3/deliveries' }]);
  });

  it('--attempts adds one indented line per attempt', async () => {
    const { run } = setup();
    const r = await run('webhooks', 'deliveries', '3', '--attempts');
    const lines = r.out.split('\n');
    expect(lines).toHaveLength(8);
    expect(lines[2]).toBe('  #1 2026-01-02 03:04:05Z 200 120ms ok');
    expect(lines[4]).toBe('  #1 2026-01-02 03:04:05Z 500 120ms HTTP 500');
    expect(lines[5]).toBe('  #2 2026-01-02 03:04:05Z - 5000ms timeout');
  });

  it('--json prints the API response unchanged', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'deliveries', '3', '--json', '--attempts')).out).toBe(JSON.stringify(list, null, 2) + '\n');
  });

  it('says so when empty', async () => {
    const { run } = setup({ reply: () => new Response('[]') });
    expect(await run('webhooks', 'deliveries', '3')).toEqual({ code: 0, out: 'no deliveries\n', err: '' });
  });

  it('sends filters as query parameters', async () => {
    const { run, calls } = setup();
    await run('webhooks', 'deliveries', '3', '--status', 'failed');
    await run('webhooks', 'deliveries', '3', '--event', 'webhook.ping');
    await run('webhooks', 'deliveries', '3', '--limit', '200');
    await run('webhooks', 'deliveries', '3', '--status', 'pending', '--event', 'budget.alert', '--limit', '5');
    expect(calls.map((c) => c.path)).toEqual([
      '/webhooks/3/deliveries?status=failed',
      '/webhooks/3/deliveries?event_type=webhook.ping',
      '/webhooks/3/deliveries?limit=200',
      '/webhooks/3/deliveries?status=pending&event_type=budget.alert&limit=5',
    ]);
  });

  it.each([
    [['deliveries']],
    [['deliveries', 'abc']],
    [['deliveries', '0']],
    [['deliveries', '3', '4']],
    [['deliveries', '3', '--status', 'done']],
    [['deliveries', '3', '--event', 'nope']],
    [['deliveries', '3', '--limit', '0']],
    [['deliveries', '3', '--limit', '201']],
    [['deliveries', '3', '--limit', 'abc']],
    [['redeliver', '3']],
    [['redeliver', 'x', '1']],
    [['redeliver', '3', '0']],
    [['redeliver', '3', '1', '--status', 'failed']],
    [['list', '--attempts']],
  ])('usage error, nothing sent: %j', async (args) => {
    const { run, calls } = setup();
    const r = await run('webhooks', ...args);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).not.toBe('');
    expect(calls).toEqual([]);
  });

  it('maps 404 and network failure to exit 1', async () => {
    expect(await setup({ reply: fail(404, 'webhook 9 not found') }).run('webhooks', 'deliveries', '9')).toEqual({
      code: 1,
      out: '',
      err: 'error: webhook 9 not found\n',
    });
    expect((await setup({ network: true }).run('webhooks', 'deliveries', '3')).code).toBe(1);
  });
});

describe('tidepool webhooks redeliver', () => {
  it('POSTs and prints the delivery id', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', 'redeliver', '3', '2')).toEqual({ code: 0, out: '42\n', err: '' });
    expect(calls).toEqual([{ method: 'POST', path: '/webhooks/3/deliveries/2/redeliver' }]);
  });

  it('prints the id of a taken-over delivery (200)', async () => {
    const reply = () => new Response(JSON.stringify(delivery(7, { status: 'pending', attempt_count: 1 })), { status: 200 });
    expect(await setup({ reply }).run('webhooks', 'redeliver', '3', '2')).toEqual({ code: 0, out: '7\n', err: '' });
  });

  it('--json prints the response', async () => {
    const { run } = setup();
    const r = await run('webhooks', 'redeliver', '3', '2', '--json');
    expect(JSON.parse(r.out).id).toBe(42);
  });

  it('409 gives the paused message and exit 1', async () => {
    const r = await setup({ reply: fail(409, 'webhook 3 is paused') }).run('webhooks', 'redeliver', '3', '2');
    expect(r).toEqual({
      code: 1,
      out: '',
      err: 'error: webhook 3 is paused; resume it with "tidepool webhooks resume 3" and try again\n',
    });
  });

  it('404 passes the API message, network failure exits 1', async () => {
    expect(await setup({ reply: fail(404, 'delivery 2 not found') }).run('webhooks', 'redeliver', '3', '2')).toEqual({
      code: 1,
      out: '',
      err: 'error: delivery 2 not found\n',
    });
    expect((await setup({ network: true }).run('webhooks', 'redeliver', '3', '2')).code).toBe(1);
  });
});

describe('tidepool webhooks ping', () => {
  const pingBody = (a: Record<string, unknown> = {}) =>
    JSON.stringify({ delivery: delivery(7, { event: { id: 7, type: 'webhook.ping', created_at: '2026-01-02T03:04:00.000Z' } }), attempt: attempt(1, a) });
  const ok = () => new Response(pingBody({ duration_ms: 142 }));

  it('prints status and duration, exit 0, one POST', async () => {
    const { run, calls } = setup({ reply: ok });
    expect(await run('webhooks', 'ping', '3')).toEqual({ code: 0, out: 'ping webhook 3: 200 in 142ms\n', err: '' });
    expect(calls).toEqual([{ method: 'POST', path: '/webhooks/3/ping' }]);
  });

  it('exits 1 on a failed attempt with a status code', async () => {
    const reply = () => new Response(pingBody({ status_code: 500, duration_ms: 88, succeeded: false, error: 'HTTP 500' }));
    expect(await setup({ reply }).run('webhooks', 'ping', '3')).toEqual({ code: 1, out: 'ping webhook 3: failed (status 500, 88ms)\n', err: '' });
  });

  it('prints the error when there is no status code', async () => {
    const reply = () => new Response(pingBody({ status_code: null, duration_ms: 5000, succeeded: false, error: 'timeout' }));
    expect(await setup({ reply }).run('webhooks', 'ping', '3')).toEqual({ code: 1, out: 'ping webhook 3: failed (timeout, 5000ms)\n', err: '' });
  });

  it('--json prints the body; exit follows the attempt', async () => {
    const r = await setup({ reply: ok }).run('webhooks', 'ping', '3', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(JSON.parse(pingBody({ duration_ms: 142 })));
    const bad = () => new Response(pingBody({ succeeded: false, status_code: 500 }));
    expect((await setup({ reply: bad }).run('webhooks', 'ping', '3', '--json')).code).toBe(1);
  });

  it('maps 404, 500 and network failure to exit 1', async () => {
    expect(await setup({ reply: fail(404, 'webhook 9 not found') }).run('webhooks', 'ping', '9')).toEqual({ code: 1, out: '', err: 'error: webhook 9 not found\n' });
    expect(await setup({ reply: fail(500, 'ping delivery could not be sent') }).run('webhooks', 'ping', '3')).toEqual({
      code: 1,
      out: '',
      err: 'error: ping delivery could not be sent\n',
    });
    expect((await setup({ network: true }).run('webhooks', 'ping', '3')).code).toBe(1);
  });

  it('usage errors exit 2 and send nothing', async () => {
    const { run, calls } = setup({ reply: ok });
    for (const args of [[], ['x'], ['0'], ['3', '4'], ['3', '--status', 'failed']]) {
      expect((await run('webhooks', 'ping', ...args)).code).toBe(2);
    }
    expect(calls).toEqual([]);
  });

  describe('--since', () => {
    it.each([
      ['30m', '2026-01-10T11:30:00.000Z'],
      ['2h', '2026-01-10T10:00:00.000Z'],
      ['1d', '2026-01-09T12:00:00.000Z'],
      ['1w', '2026-01-03T12:00:00.000Z'],
      ['2026-01-02', '2026-01-02T00:00:00.000Z'],
      ['2026-01-02T03:00:00+02:00', '2026-01-02T01:00:00.000Z'],
    ])('%s is sent as since=%s', async (value, iso) => {
      const { run, calls } = setup();
      expect((await run('webhooks', 'deliveries', '3', '--since', value)).code).toBe(0);
      expect(calls).toEqual([{ method: 'GET', path: `/webhooks/3/deliveries?since=${encodeURIComponent(iso)}` }]);
    });

    it('combines with --status, --event and --limit', async () => {
      const { run, calls } = setup();
      await run('webhooks', 'deliveries', '3', '--since', '2h', '--status', 'failed', '--event', 'budget.alert', '--limit', '5');
      const q = new URL('http://x' + calls[0]!.path).searchParams;
      expect(Object.fromEntries(q)).toMatchObject({ since: '2026-01-10T10:00:00.000Z', status: 'failed', event_type: 'budget.alert', limit: '5' });
    });

    it('works with --json, and an empty result says so', async () => {
      expect((await setup().run('webhooks', 'deliveries', '3', '--since', '1d', '--json')).out).toBe(JSON.stringify(list, null, 2) + '\n');
      const { run } = setup({ reply: () => new Response('[]') });
      expect(await run('webhooks', 'deliveries', '3', '--since', '1d')).toEqual({ code: 0, out: 'no deliveries\n', err: '' });
    });

    it.each(['abc', '0h', '-1h', '2x', '2026-13-01', '2026-01-02T03:00:00', ''])('rejects %j without calling the API', async (value) => {
      const { run, calls } = setup();
      // `-1h` as a separate argument is read by main's lenient parse as -h (help), so give it with `=`.
      const r = await run('webhooks', 'deliveries', '3', `--since=${value}`);
      expect(r.code).toBe(2);
      expect(r.err).toContain('--since');
      expect(r.err).toContain('usage: tidepool webhooks deliveries');
      expect(calls).toEqual([]);
    });

    it('is mentioned in the usage text', async () => {
      const { run } = setup();
      expect((await run('webhooks', 'deliveries', '3', '--bogus')).err).toContain('--since <duration|date>');
    });

    it('is not accepted by other subcommands', async () => {
      const { run } = setup();
      expect((await run('webhooks', 'list', '--since', '1h')).code).toBe(2);
    });
  });
});
