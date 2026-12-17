import { describe, expect, it } from 'vitest';
import { maintenanceCommand } from '../src/commands/maintenance.js';
import { main } from '../src/main.js';

const services = [
  { id: 1, name: 'Billing', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 2, name: 'search', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
];
const win = {
  id: 7,
  service_id: 1,
  title: 'DB upgrade',
  description: 'minor',
  starts_at: '2026-01-07T02:00:00.000Z',
  ends_at: '2026-01-07T03:00:00.000Z',
  canceled_at: null,
  created_at: '2026-01-06T00:00:00.000Z',
  updated_at: '2026-01-06T00:00:00.000Z',
  state: 'scheduled',
};

function setup(opts: { windows?: unknown[]; reply?: () => Response; stdin?: string; isTTY?: boolean } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const path = url.replace('http://api', '');
    calls.push({
      method: init?.method ?? 'GET',
      path,
      ...(init?.body ? { body: JSON.parse(init.body as string) } : {}),
    });
    if (path === '/services') return new Response(JSON.stringify(services));
    if (init?.method === 'POST' || init?.method === 'PATCH') return opts.reply ? opts.reply() : new Response(JSON.stringify(win));
    if (path.startsWith('/maintenance/overlaps')) return opts.reply ? opts.reply() : new Response(JSON.stringify(opts.windows ?? [win]));
    return new Response(JSON.stringify(opts.windows ?? [win]));
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const isTTY = opts.isTTY ?? opts.stdin !== undefined;
  const stdin = Object.assign(
    (async function* () {
      if (opts.stdin !== undefined) yield Buffer.from(opts.stdin);
    })(),
    { isTTY },
  );
  const run = async (...argv: string[]) => {
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [maintenanceCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
      stdin: stdin as never,
    });
    return { code, out, err };
  };
  return { run, calls };
}
const fail = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status });
const goodCreate = ['maintenance', 'create', 'billing', '--title', 'DB upgrade', '--start', '2026-01-07T04:00:00+02:00', '--end', '2026-01-07T03:00:00Z'];

describe('tidepool maintenance list', () => {
  it('prints a table of all windows', async () => {
    const { run, calls } = setup();
    expect(await run('maintenance', 'list')).toEqual({
      code: 0,
      out:
        'ID  SERVICE  TITLE       START                 END                   STATE\n' +
        '7   Billing  DB upgrade  2026-01-07 02:00:00Z  2026-01-07 03:00:00Z  scheduled\n',
      err: '',
    });
    expect(calls.map((c) => c.path)).toEqual(['/maintenance', '/services']);
  });

  it('filters by service and state', async () => {
    const { run, calls } = setup();
    await run('maintenance', 'list', 'billing', '--state', 'active');
    expect(calls.map((c) => c.path)).toEqual(['/services', '/maintenance?service_id=1&state=active']);
  });

  it('prints a message when empty and the array with --json', async () => {
    expect((await setup({ windows: [] }).run('maintenance', 'list')).out).toBe('no maintenance windows\n');
    expect(JSON.parse((await setup().run('maintenance', 'list', '--json')).out)).toEqual([win]);
  });

  it.each([
    [['maintenance', 'list', '--state', 'nope']],
    [['maintenance', 'list', '--bogus']],
    [['maintenance', 'list', 'a', 'b']],
    [['maintenance', 'list', 'nope']],
    [['maintenance', 'list', '--title', 'x']],
    [['maintenance', 'wat']],
  ])('usage error %j exits 2', async (argv) => {
    const r = await setup().run(...argv);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
  });
});

describe('tidepool maintenance create', () => {
  it('posts normalised UTC times and prints the window', async () => {
    const { run, calls } = setup();
    const r = await run(...goodCreate, '--description', 'minor');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Title        DB upgrade\n');
    expect(r.out).toContain('Start        2026-01-07 02:00:00Z\n');
    expect(calls[1]).toEqual({
      method: 'POST',
      path: '/services/1/maintenance',
      body: { title: 'DB upgrade', starts_at: '2026-01-07T02:00:00.000Z', ends_at: '2026-01-07T03:00:00.000Z', description: 'minor' },
    });
  });

  it('--json prints the window', async () => {
    expect(JSON.parse((await setup().run(...goodCreate, '--json')).out)).toEqual(win);
  });

  it.each([
    ['missing title', ['maintenance', 'create', 'billing', '--start', '2026-01-07T02:00Z', '--end', '2026-01-07T03:00Z']],
    ['missing start', ['maintenance', 'create', 'billing', '--title', 't', '--end', '2026-01-07T03:00Z']],
    ['missing end', ['maintenance', 'create', 'billing', '--title', 't', '--start', '2026-01-07T03:00Z']],
    ['date only', ['maintenance', 'create', 'billing', '--title', 't', '--start', '2026-01-07', '--end', '2026-01-08T00:00Z']],
    ['free text', ['maintenance', 'create', 'billing', '--title', 't', '--start', 'tomorrow', '--end', '2026-01-08T00:00Z']],
    ['no timezone', ['maintenance', 'create', 'billing', '--title', 't', '--start', '2026-01-07T02:00:00', '--end', '2026-01-08T00:00Z']],
    ['end before start', ['maintenance', 'create', 'billing', '--title', 't', '--start', '2026-01-07T03:00Z', '--end', '2026-01-07T02:00Z']],
    ['no service', ['maintenance', 'create', '--title', 't', '--start', '2026-01-07T02:00Z', '--end', '2026-01-07T03:00Z']],
    ['unknown option', [...goodCreate, '--bogus']],
  ])('%s exits 2 without calling the API', async (_n, argv) => {
    const { run, calls } = setup();
    const r = await run(...argv);
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('unknown service exits 2', async () => {
    const r = await setup().run('maintenance', 'create', 'nope', '--title', 't', '--start', '2026-01-07T02:00Z', '--end', '2026-01-07T03:00Z');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown service "nope"');
  });

  it.each([
    [409, 'maintenance window overlaps window 3'],
    [400, 'starts_at must not be in the past'],
    [404, 'service 1 not found'],
  ])('surfaces API %i', async (status, msg) => {
    const r = await setup({ reply: fail(status, msg) }).run(...goodCreate);
    expect(r).toEqual({ code: 1, out: '', err: `error: ${msg}\n` });
  });
});

describe('tidepool maintenance cancel', () => {
  it('-y also skips the prompt', async () => {
    const { run, calls } = setup();
    expect((await run('maintenance', 'cancel', '7', '-y')).code).toBe(0);
    expect(calls).toEqual([{ method: 'POST', path: '/maintenance/7/cancel' }]);
  });

  it.each(['y\n', 'YES\n'])('cancels on a TTY after %j', async (answer) => {
    const { run, calls } = setup({ stdin: answer });
    expect(await run('maintenance', 'cancel', '7')).toEqual({
      code: 0,
      out: 'canceled maintenance window 7: DB upgrade\n',
      err: 'Cancel maintenance window 7? [y/N] ',
    });
    expect(calls).toHaveLength(1);
  });

  it.each(['n\n', '\n', ''])('aborts on a TTY after %j', async (answer) => {
    const { run, calls } = setup({ stdin: answer });
    expect(await run('maintenance', 'cancel', '7')).toEqual({
      code: 1,
      out: '',
      err: 'Cancel maintenance window 7? [y/N] aborted\n',
    });
    expect(calls).toEqual([]);
  });

  it('refuses without --yes when stdin is not a terminal', async () => {
    const { run, calls } = setup({ isTTY: false });
    const r = await run('maintenance', 'cancel', '7');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--yes');
    expect(calls).toEqual([]);
  });

  it('rejects a bad id before prompting', async () => {
    const { run, calls } = setup({ stdin: 'y\n' });
    const r = await run('maintenance', 'cancel', 'abc');
    expect(r.code).toBe(2);
    expect(r.err).not.toContain('[y/N]');
    expect(calls).toEqual([]);
  });

  it('--json keeps stdout pure JSON and prompts on stderr', async () => {
    const r = await setup({ stdin: 'y\n' }).run('maintenance', 'cancel', '7', '--json');
    expect(JSON.parse(r.out)).toEqual(win);
    expect(r.err).toBe('Cancel maintenance window 7? [y/N] ');
  });

  it('--yes is an unknown option on other subcommands', async () => {
    const r = await setup().run('maintenance', 'list', '--yes');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown option --yes');
  });

  it('cancels and prints a confirmation', async () => {
    const { run, calls } = setup();
    expect(await run('maintenance', 'cancel', '7', '--yes')).toEqual({ code: 0, out: 'canceled maintenance window 7: DB upgrade\n', err: '' });
    expect(calls).toEqual([{ method: 'POST', path: '/maintenance/7/cancel' }]);
  });

  it('--json prints the window', async () => {
    expect(JSON.parse((await setup().run('maintenance', 'cancel', '7', '--json', '--yes')).out)).toEqual(win);
  });

  it.each([['abc'], ['0'], ['1.5'], ['-1']])('rejects id %s with exit 2', async (id) => {
    const { run, calls } = setup();
    expect((await run('maintenance', 'cancel', id)).code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('rejects a missing id and extra arguments', async () => {
    expect((await setup().run('maintenance', 'cancel')).code).toBe(2);
    expect((await setup().run('maintenance', 'cancel', '1', '2')).code).toBe(2);
  });

  it.each([
    [404, 'maintenance window 9 not found'],
    [409, 'maintenance window 7 is canceled and cannot be canceled'],
  ])('surfaces API %i', async (status, msg) => {
    const r = await setup({ reply: fail(status, msg) }).run('maintenance', 'cancel', '7', '--yes');
    expect(r).toEqual({ code: 1, out: '', err: `error: ${msg}\n` });
  });
});

describe('tidepool maintenance', () => {
  it('prints usage with no subcommand', async () => {
    const r = await setup().run('maintenance');
    expect(r.code).toBe(0);
    expect(r.out).toContain('tidepool maintenance cancel <id>');
  });
});

describe('maintenance list with --tz', () => {
  it('shows times in the zone', async () => {
    const { run } = setup();
    const r = await run('maintenance', 'list', '--tz', 'Europe/Berlin');
    expect(r.out).toContain('2026-01-07 03:00:00 CET');
    expect(r.out).toContain('2026-01-07 04:00:00 CET');
  });
  it('keeps --json in UTC', async () => {
    const { run } = setup();
    const r = await run('maintenance', 'list', '--json', '--tz', 'Europe/Berlin');
    expect(r.out).toContain('2026-01-07T02:00:00.000Z');
    expect(r.out).not.toContain('CET');
  });
});

describe('tidepool maintenance overlaps', () => {
  it('queries overlapping windows with ISO dates', async () => {
    const { run, calls } = setup();
    const r = await run('maintenance', 'overlaps', '--from', '2026-01-07T00:00:00Z', '--to', '2026-01-07T04:00:00Z');
    expect(r.code).toBe(0);
    expect(r.out).toContain('DB upgrade');
    expect(calls.map((c) => c.path)).toEqual(['/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-07T04%3A00%3A00.000Z', '/services']);
  });

  it('accepts date-only --from and --to', async () => {
    const { run, calls } = setup();
    await run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08');
    expect(calls[0]!.path).toEqual('/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-08T23%3A59%3A59.999Z');
  });

  it('accepts ISO-8601 with offset', async () => {
    const { run, calls } = setup();
    await run('maintenance', 'overlaps', '--from', '2026-01-07T02:00:00+02:00', '--to', '2026-01-07T04:00:00Z');
    expect(calls[0]!.path).toEqual('/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-07T04%3A00%3A00.000Z');
  });

  it('filters by service', async () => {
    const { run, calls } = setup();
    await run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08', '--service', 'billing');
    expect(calls.map((c) => c.path)).toEqual(['/services', '/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-08T23%3A59%3A59.999Z&service_id=1']);
  });

  it('prints empty result with a message', async () => {
    expect((await setup({ windows: [] }).run('maintenance', 'overlaps', '--from', '2026-01-05', '--to', '2026-01-06')).out).toBe(
      'no overlapping maintenance windows\n',
    );
  });

  it('--json prints the array', async () => {
    expect(JSON.parse((await setup().run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08', '--json')).out)).toEqual([win]);
  });

  it.each([
    ['missing from', ['maintenance', 'overlaps', '--to', '2026-01-08']],
    ['missing to', ['maintenance', 'overlaps', '--from', '2026-01-07']],
    ['to before from', ['maintenance', 'overlaps', '--from', '2026-01-08', '--to', '2026-01-07']],
    ['to equals from', ['maintenance', 'overlaps', '--from', '2026-01-07T00:00:00Z', '--to', '2026-01-07T00:00:00Z']],
    ['bad from', ['maintenance', 'overlaps', '--from', 'tomorrow', '--to', '2026-01-08']],
    ['bad to', ['maintenance', 'overlaps', '--from', '2026-01-07', '--to', 'nope']],
    ['stray positional', ['maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08', 'extra']],
    ['--state on overlaps', ['maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08', '--state', 'active']],
  ])('%s exits 2', async (_n, argv) => {
    const { run, calls } = setup();
    const r = await run(...argv);
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('unknown service exits 2', async () => {
    const r = await setup().run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08', '--service', 'nope');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown service "nope"');
  });

  it('surfaces API 400', async () => {
    const r = await setup({ reply: fail(400, 'bad request') }).run('maintenance', 'overlaps', '--from', '2026-01-07', '--to', '2026-01-08');
    expect(r).toEqual({ code: 1, out: '', err: 'error: bad request\n' });
  });
});

describe('tidepool maintenance edit', () => {
  it('sends only the given fields, normalised', async () => {
    const { run, calls } = setup();
    const r = await run('maintenance', 'edit', '7', '--end', '2026-01-07T05:00:00+02:00');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Title        DB upgrade');
    expect(calls).toEqual([{ method: 'PATCH', path: '/maintenance/7', body: { ends_at: '2026-01-07T03:00:00.000Z' } }]);
  });

  it('sends all four fields', async () => {
    const { run, calls } = setup();
    const r = await run('maintenance', 'edit', '7', '--title', 'T', '--start', '2026-01-07T01:00:00Z', '--end', '2026-01-07T02:00:00Z', '--description', 'd');
    expect(r.code).toBe(0);
    expect(calls[0]).toEqual({
      method: 'PATCH',
      path: '/maintenance/7',
      body: { title: 'T', starts_at: '2026-01-07T01:00:00.000Z', ends_at: '2026-01-07T02:00:00.000Z', description: 'd' },
    });
  });

  it('prints JSON', async () => {
    expect(JSON.parse((await setup().run('maintenance', 'edit', '7', '--title', 'x', '--json')).out)).toEqual(win);
  });

  it.each([
    [['edit', '7']],
    [['edit', 'x', '--title', 'a']],
    [['edit', '0', '--title', 'a']],
    [['edit', '--title', 'a']],
    [['edit', '1', '2', '--title', 'a']],
    [['edit', '7', '--start', '2026-01-07']],
    [['edit', '7', '--end', '2026-01-07T05:00:00']],
    [['edit', '7', '--start', '2026-01-07T05:00:00Z', '--end', '2026-01-07T05:00:00Z']],
    [['edit', '7', '--state', 'x']],
  ])('exits 2 on bad usage %j', async (args) => {
    const { run, calls } = setup();
    expect((await run('maintenance', ...args)).code).toBe(2);
    expect(calls).toEqual([]);
  });

  it.each([
    [409, 'window 7 is completed'],
    [404, 'maintenance window 7 not found'],
    [400, 'ends_at must be after starts_at'],
  ])('prints API %i errors and exits 1', async (status, msg) => {
    const r = await setup({ reply: fail(status, msg) }).run('maintenance', 'edit', '7', '--title', 'x');
    expect(r).toEqual({ code: 1, out: '', err: `error: ${msg}\n` });
  });
});
