import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown };

function setup(opts: { status?: number; error?: string; capped?: boolean; networkError?: boolean } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? 'GET', path, body });
    if (path === '/services') return new Response(JSON.stringify([{ id: 7, name: 'Checkout', owner_team: 't' }]));
    if (opts.networkError) throw new Error('down');
    if (opts.status) return new Response(JSON.stringify({ error: opts.error ?? 'bad' }), { status: opts.status });
    return new Response(
      JSON.stringify({
        id: 31,
        service_id: 7,
        title: body.title,
        severity: opts.capped ? 'SEV3' : body.severity,
        severity_capped_from: opts.capped ? body.severity : null,
        responder: body.responder ?? 'Oncall Ann',
      }),
      { status: 201 },
    );
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'create', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

const base = ['--service', 'checkout', '--severity', 'sev1', '--title', ' Down '];
const posts = (t: ReturnType<typeof setup>) => t.calls.filter((c) => c.method === 'POST');

describe('tidepool incidents create', () => {
  it('creates by service name without a responder key', async () => {
    const t = setup();
    expect(await t.run(base)).toBe(0);
    expect(posts(t)).toEqual([{ method: 'POST', path: '/incidents', body: { service_id: 7, title: 'Down', severity: 'SEV1' } }]);
    expect(t.out()).toBe('created #31 SEV1 — Down\nservice Checkout\nresponder Oncall Ann\n');
  });

  it('sends --responder and resolves a service by id', async () => {
    const t = setup();
    expect(await t.run(['--service', '7', '--severity', 'SEV2', '--title', 'x', '--responder', ' Bob '])).toBe(0);
    expect(posts(t)[0]?.body).toEqual({ service_id: 7, title: 'x', severity: 'SEV2', responder: 'Bob' });
  });

  it('--json prints the raw response', async () => {
    const t = setup({ capped: true });
    expect(await t.run([...base, '--json'])).toBe(0);
    expect(JSON.parse(t.out()).severity_capped_from).toBe('SEV1');
  });

  it('notes a maintenance cap', async () => {
    const t = setup({ capped: true });
    expect(await t.run(base)).toBe(0);
    expect(t.out()).toContain('note: severity capped from SEV1 to SEV3: service is in planned maintenance\n');
  });

  it.each([
    ['missing flag', ['--service', 'checkout', '--severity', 'SEV1']],
    ['bad severity', ['--service', 'checkout', '--severity', '1', '--title', 'x']],
    ['empty title', ['--service', 'checkout', '--severity', 'SEV1', '--title', '  ']],
    ['empty responder', [...base, '--responder', ' ']],
    ['unknown service', ['--service', 'nope', '--severity', 'SEV1', '--title', 'x']],
  ])('usage error: %s', async (_n, args) => {
    const t = setup();
    expect(await t.run(args)).not.toBe(0);
    expect(posts(t)).toEqual([]);
    expect(t.err()).not.toBe('');
  });

  it('bad severity lists allowed values', async () => {
    const t = setup();
    await t.run(['--service', 'checkout', '--severity', '1', '--title', 'x']);
    expect(t.err()).toContain('allowed: SEV1, SEV2, SEV3, SEV4');
  });

  it.each([409, 400])('API %i exits 1 with the message', async (status) => {
    const t = setup({ status, error: 'service is archived' });
    expect(await t.run(base)).toBe(1);
    expect(t.err()).toContain('service is archived');
  });

  it('leaves network errors to the shared handler', async () => {
    const t = setup({ networkError: true });
    expect(await t.run(base)).toBe(1);
    expect(t.err()).toMatch(/^error: /);
  });
});
