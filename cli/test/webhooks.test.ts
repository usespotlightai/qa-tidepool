import { describe, expect, it } from 'vitest';
import { webhooksCommand } from '../src/commands/webhooks.js';
import { main } from '../src/main.js';

const services = [
  { id: 1, name: 'Billing', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
  { id: 2, name: 'search', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 },
];
const hook = {
  id: 3,
  url: 'https://hook.example/a',
  event_types: ['incident.created', 'budget.alert'],
  service_id: 1,
  paused: false,
  description: 'd',
  secret_set: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};
const global = { ...hook, id: 4, service_id: null, paused: true };

function setup(opts: { hooks?: unknown[]; reply?: () => Response; network?: boolean; stdin?: string; isTTY?: boolean } = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (opts.network) throw new Error('down');
    const path = url.replace('http://api', '');
    calls.push({ method: init?.method ?? 'GET', url, path, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) } as never);
    if (path === '/services') return new Response(JSON.stringify(services));
    if (opts.reply) return opts.reply();
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (init?.method === 'POST') return new Response(JSON.stringify({ ...hook, secret: 'whsec_abc' }));
    return new Response(JSON.stringify(opts.hooks ?? [hook, global]));
  }) as unknown as typeof fetch;
  let out = '';
  let err = '';
  const isTTY = opts.isTTY ?? (opts.stdin !== undefined);
  const stdin = Object.assign(
    (async function* () {
      if (opts.stdin !== undefined) yield Buffer.from(opts.stdin);
    })(),
    { isTTY },
  );
  const run = async (...argv: string[]) => {
    out = '';
    err = '';
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [webhooksCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
      stdin: stdin as never,
    });
    return { code, out, err };
  };
  return { run, calls: calls as { method: string; path: string; url: string; body?: unknown }[] };
}
const fail = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status });
const good = ['webhooks', 'create', '--target', 'https://hook.example/a', '--events', 'incident.created,budget.alert'];

describe('tidepool webhooks list', () => {
  it('prints a table, null service as all', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', 'list')).toEqual({
      code: 0,
      out:
        'ID  URL                     EVENTS                         SERVICE  PAUSED\n' +
        '3   https://hook.example/a  incident.created,budget.alert  Billing  no\n' +
        '4   https://hook.example/a  incident.created,budget.alert  all      yes\n',
      err: '',
    });
    expect(calls[0]?.path).toBe('/webhooks');
  });

  it('filters by service name and id', async () => {
    const { run, calls } = setup();
    await run('webhooks', 'list', '--service', 'billing');
    await run('webhooks', 'list', '--service', '2');
    expect(calls.filter((c) => c.path.startsWith('/webhooks')).map((c) => c.path)).toEqual(['/webhooks?service_id=1', '/webhooks?service_id=2']);
  });

  it('--paused sends paused=true', async () => {
    const { run, calls } = setup();
    await run('webhooks', 'list', '--paused');
    expect(calls[0]?.path).toBe('/webhooks?paused=true');
  });

  it('--json prints the raw array', async () => {
    const { run } = setup();
    const r = await run('webhooks', 'list', '--json');
    expect(JSON.parse(r.out)).toEqual([hook, global]);
  });

  it('says so when empty', async () => {
    const { run } = setup({ hooks: [] });
    expect(await run('webhooks', 'list')).toEqual({ code: 0, out: 'no webhooks\n', err: '' });
  });

  it('unknown service is a usage error', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'list', '--service', 'nope')).code).toBe(2);
  });
});

describe('tidepool webhooks create', () => {
  it('sends the body, with --url as API base and --target as the webhook', async () => {
    const { run, calls } = setup();
    const r = await run(...good);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://api/webhooks',
      body: { url: 'https://hook.example/a', event_types: ['incident.created', 'budget.alert'] },
    });
    expect(Object.keys(calls[0]?.body as object)).toEqual(['url', 'event_types']);
  });

  it('sends optional fields and resolves the service', async () => {
    const { run, calls } = setup();
    await run(...good, '--service', 'search', '--description', 'x', '--secret', 'abcdefghijklmnop');
    expect(calls.at(-1)?.body).toEqual({
      url: 'https://hook.example/a',
      event_types: ['incident.created', 'budget.alert'],
      service_id: 2,
      description: 'x',
      secret: 'abcdefghijklmnop',
    });
  });

  it('prints the secret once on stdout and the warning on stderr', async () => {
    const { run } = setup();
    const r = await run(...good);
    expect(r.out).toContain('Secret       whsec_abc\n');
    expect(r.out).not.toContain('not be shown again');
    expect(r.err).toBe('Save this secret now; it will not be shown again.\n');
  });

  it('--json includes the secret', async () => {
    const { run } = setup();
    const r = await run(...good, '--json');
    expect(JSON.parse(r.out)).toMatchObject({ id: 3, secret: 'whsec_abc' });
    expect(r.err).toBe('');
  });

  it('rejects unknown events, listing all six, without a request', async () => {
    const { run, calls } = setup();
    const r = await run('webhooks', 'create', '--target', 'https://h.example', '--events', 'incident.created,bogus');
    expect(r.code).toBe(2);
    for (const t of ['incident.created', 'incident.acknowledged', 'incident.resolved', 'incident.escalated', 'budget.alert', 'maintenance.started']) {
      expect(r.err).toContain(t);
    }
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['missing --target', ['webhooks', 'create', '--events', 'budget.alert']],
    ['missing --events', ['webhooks', 'create', '--target', 'https://h.example']],
    ['bad scheme', ['webhooks', 'create', '--target', 'ftp://h.example', '--events', 'budget.alert']],
    ['not a url', ['webhooks', 'create', '--target', 'nope', '--events', 'budget.alert']],
    ['empty events', ['webhooks', 'create', '--target', 'https://h.example', '--events', ' , ']],
    ['unknown service', [...good, '--service', 'nope']],
    ['stray positional', [...good, 'extra']],
  ])('usage error: %s', async (_n, argv) => {
    const { run, calls } = setup();
    const r = await run(...argv);
    expect(r.code).toBe(2);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('missing --target mentions it in the message', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'create', '--events', 'budget.alert')).err).toContain('missing --target');
  });

  it('API 400 exits 1 with the message', async () => {
    const { run } = setup({ reply: fail(400, 'invalid request') });
    expect(await run(...good)).toEqual({ code: 1, out: '', err: 'error: invalid request\n' });
  });
});

describe('tidepool webhooks update', () => {
  const patches = (calls: { method: string; path: string; body?: unknown }[]) => calls.filter((c) => c.method === 'PATCH');

  it.each([
    ['--target', ['--target', 'https://hook.example/b'], { url: 'https://hook.example/b' }],
    ['--events', ['--events', 'incident.resolved'], { event_types: ['incident.resolved'] }],
    ['--description', ['--description', 'new'], { description: 'new' }],
    ['--description ""', ['--description', ''], { description: '' }],
    ['--service by name', ['--service', 'billing'], { service_id: 1 }],
    ['--service by id', ['--service', '2'], { service_id: 2 }],
    ['--no-service', ['--no-service'], { service_id: null }],
  ])('%s sends only that field', async (_n, args, body) => {
    const { run, calls } = setup({ reply: () => new Response(JSON.stringify(hook)) });
    const r = await run('webhooks', 'update', '3', ...(args as string[]));
    expect(r.code).toBe(0);
    expect(patches(calls)).toHaveLength(1);
    expect(patches(calls)[0]).toMatchObject({ path: '/webhooks/3', body });
    expect(patches(calls)[0]?.body).toEqual(body);
  });

  it('sends every given field together', async () => {
    const { run, calls } = setup({ reply: () => new Response(JSON.stringify(hook)) });
    await run('webhooks', 'update', '3', '--target', 'https://hook.example/b', '--events', 'budget.alert', '--description', 'x', '--service', 'search');
    expect(patches(calls)[0]?.body).toEqual({ url: 'https://hook.example/b', event_types: ['budget.alert'], service_id: 2, description: 'x' });
  });

  it('trims and dedupes --events', async () => {
    const { run, calls } = setup({ reply: () => new Response(JSON.stringify(hook)) });
    await run('webhooks', 'update', '3', '--events', ' budget.alert , incident.created,budget.alert');
    expect(patches(calls)[0]?.body).toEqual({ event_types: ['budget.alert', 'incident.created'] });
  });

  it('prints updated webhook and the detail, naming the service', async () => {
    const { run } = setup({ reply: () => new Response(JSON.stringify(hook)) });
    expect(await run('webhooks', 'update', '3', '--description', 'd')).toEqual({
      code: 0,
      out:
        'updated webhook 3\n' +
        'ID           3\n' +
        'URL          https://hook.example/a\n' +
        'Events       incident.created, budget.alert\n' +
        'Service      Billing\n' +
        'Paused       no\n' +
        'Description  d\n',
      err: '',
    });
  });

  it('shows all for a subscription without a service', async () => {
    const { run } = setup({ reply: () => new Response(JSON.stringify(global)) });
    expect((await run('webhooks', 'update', '4', '--no-service')).out).toContain('Service      all\n');
  });

  it('--json prints the object', async () => {
    const { run } = setup({ reply: () => new Response(JSON.stringify(hook)) });
    const r = await run('webhooks', 'update', '3', '--description', 'd', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(hook);
  });

  it.each([
    ['no options', ['webhooks', 'update', '3']],
    ['missing id', ['webhooks', 'update', '--description', 'x']],
    ['id 0', ['webhooks', 'update', '0', '--description', 'x']],
    ['id abc', ['webhooks', 'update', 'abc', '--description', 'x']],
    ['extra positional', ['webhooks', 'update', '3', '4', '--description', 'x']],
    ['bad scheme', ['webhooks', 'update', '3', '--target', 'ftp://x']],
    ['unknown event', ['webhooks', 'update', '3', '--events', 'bogus']],
    ['empty events', ['webhooks', 'update', '3', '--events', ' , ']],
    ['--service with --no-service', ['webhooks', 'update', '3', '--service', 'billing', '--no-service']],
    ['unknown service', ['webhooks', 'update', '3', '--service', 'nope']],
    ['--secret', ['webhooks', 'update', '3', '--secret', 'abcdefghijklmnop']],
    ['--paused', ['webhooks', 'update', '3', '--paused']],
  ])('usage error without a request: %s', async (_n, argv) => {
    const { run, calls } = setup();
    const r = await run(...argv);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(patches(calls)).toHaveLength(0);
  });

  it('names the conflict and the missing options', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'update', '3')).err).toContain('give at least one of');
    expect((await run('webhooks', 'update', '3', '--service', '1', '--no-service')).err).toContain('--service and --no-service cannot be used together');
  });

  it('--no-service is rejected on other subcommands', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'list', '--no-service')).code).toBe(2);
  });

  it.each([
    [404, 'webhook 9 not found'],
    [400, 'unknown service 5'],
    [409, 'subscription already exists'],
  ])('API %i exits 1 with the message', async (status, msg) => {
    const { run } = setup({ reply: fail(status, msg) });
    expect(await run('webhooks', 'update', '9', '--target', 'https://hook.example/b')).toEqual({ code: 1, out: '', err: `error: ${msg}\n` });
  });
});

describe.each(['pause', 'resume'] as const)('tidepool webhooks %s', (sub) => {
  const word = sub === 'pause' ? 'paused' : 'resumed';
  it('POSTs to the right path', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', sub, '3')).toEqual({ code: 0, out: `${word} webhook 3\n`, err: '' });
    expect(calls[0]).toMatchObject({ method: 'POST', path: `/webhooks/3/${sub}` });
  });
  it('--json prints the object', async () => {
    const { run } = setup();
    expect(JSON.parse((await run('webhooks', sub, '3', '--json')).out)).toMatchObject({ id: 3 });
  });
  it.each(['abc', '0', '-1', '1.5'])('rejects id %s', async (id) => {
    const { run, calls } = setup();
    expect((await run('webhooks', sub, id)).code).toBe(2);
    expect(calls).toHaveLength(0);
  });
  it('404 exits 1', async () => {
    const { run } = setup({ reply: fail(404, 'webhook 9 not found') });
    expect(await run('webhooks', sub, '9')).toEqual({ code: 1, out: '', err: 'error: webhook 9 not found\n' });
  });
});

describe('tidepool webhooks delete', () => {
  it('--yes sends DELETE and prints deleted message', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', 'delete', '3', '--yes')).toEqual({ code: 0, out: 'deleted webhook 3\n', err: '' });
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/webhooks/3' });
  });

  it('-y works like --yes', async () => {
    const { run, calls } = setup();
    expect(await run('webhooks', 'delete', '3', '-y')).toEqual({ code: 0, out: 'deleted webhook 3\n', err: '' });
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/webhooks/3' });
  });

  it('TTY with y input deletes', async () => {
    const { run, calls } = setup({ stdin: 'y\n', isTTY: true });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(0);
    expect(r.out).toBe('deleted webhook 3\n');
    expect(r.err).toBe('Delete webhook 3? [y/N] ');
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/webhooks/3' });
  });

  it('TTY with yes input deletes', async () => {
    const { run, calls } = setup({ stdin: 'yes\n', isTTY: true });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(0);
    expect(r.out).toBe('deleted webhook 3\n');
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/webhooks/3' });
  });

  it('TTY with n input aborts without DELETE', async () => {
    const { run, calls } = setup({ stdin: 'n\n', isTTY: true });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toBe('Delete webhook 3? [y/N] aborted\n');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('TTY with empty input aborts without DELETE', async () => {
    const { run, calls } = setup({ stdin: '\n', isTTY: true });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(1);
    expect(r.err).toContain('Delete webhook 3? [y/N] ');
    expect(r.err).toContain('aborted');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('TTY with EOF aborts without DELETE', async () => {
    const { run, calls } = setup({ stdin: '', isTTY: true });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(1);
    expect(r.err).toContain('Delete webhook 3? [y/N] ');
    expect(r.err).toContain('aborted');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('no TTY and no --yes exits 2 without DELETE', async () => {
    const { run, calls } = setup({ isTTY: false });
    const r = await run('webhooks', 'delete', '3');
    expect(r.code).toBe(2);
    expect(r.err).toContain('refusing to delete without confirmation');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('--json output format', async () => {
    const { run } = setup();
    const r = await run('webhooks', 'delete', '3', '--yes', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ id: 3 });
  });

  it('404 response exits 1 with error message', async () => {
    const { run } = setup({ reply: fail(404, 'webhook 9 not found') });
    const r = await run('webhooks', 'delete', '9', '--yes');
    expect(r.code).toBe(1);
    expect(r.err).toBe('error: webhook 9 not found\n');
  });

  it.each(['abc', '0', '-1', '1.5'])('rejects id %s', async (id) => {
    const { run, calls } = setup();
    expect((await run('webhooks', 'delete', id, '--yes')).code).toBe(2);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('missing id is a usage error', async () => {
    const { run, calls } = setup();
    expect((await run('webhooks', 'delete', '--yes')).code).toBe(2);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('stray --yes on another subcommand is rejected', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'pause', '3', '--yes')).code).toBe(2);
  });
});

describe('tidepool webhooks general', () => {
  it('no subcommand prints usage', async () => {
    const { run } = setup();
    const r = await run('webhooks');
    expect(r.code).toBe(0);
    expect(r.out).toContain('--target');
  });
  it('unknown subcommand is a usage error', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'frobnicate', '1')).code).toBe(2);
  });
  it('stray option is a usage error', async () => {
    const { run } = setup();
    expect((await run('webhooks', 'pause', '3', '--events', 'budget.alert')).code).toBe(2);
    expect((await run('webhooks', 'list', '--secret', 'x')).code).toBe(2);
  });
  it('network failure exits 1', async () => {
    const { run } = setup({ network: true });
    expect((await run('webhooks', 'list')).code).toBe(1);
  });
});
