import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown; user: string | null };

function setup(opts: { status?: number; error?: string; env?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const user = new Headers(init?.headers).get('x-tidepool-user');
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body, user });
    if (opts.status) return new Response(JSON.stringify({ error: opts.error ?? 'incident not found' }), { status: opts.status });
    return new Response(
      JSON.stringify({ id: 12, title: body?.title ?? 'old', severity: body?.severity ?? 'SEV3', responder: body?.responder ?? null }),
    );
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'edit', ...args], { TIDEPOOL_URL: 'http://api', ...opts.env }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool incidents edit', () => {
  it('sends each option alone', async () => {
    for (const [args, body] of [
      [['--title', ' New '], { title: 'New' }],
      [['--severity', 'SEV1'], { severity: 'SEV1' }],
      [['--responder', ' ann '], { responder: 'ann' }],
      [['--clear-responder'], { responder: null }],
    ] as const) {
      const t = setup();
      expect(await t.run(['12', ...args])).toBe(0);
      expect(t.calls).toEqual([{ method: 'PATCH', path: '/incidents/12', body, user: null }]);
    }
  });

  it('combines options and uppercases severity', async () => {
    const t = setup();
    expect(await t.run(['12', '--title', 'T', '--severity', 'sev2', '--responder', 'bo'])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ title: 'T', severity: 'SEV2', responder: 'bo' });
    expect(t.out()).toBe('updated #12 SEV2 — T\nresponder bo\n');
  });

  it('prints (none) for a cleared responder', async () => {
    const t = setup();
    await t.run(['12', '--clear-responder']);
    expect(t.out()).toBe('updated #12 SEV3 — old\nresponder (none)\n');
  });

  it.each([
    ['bad severity', ['12', '--severity', 'SEV9']],
    ['no options', ['12']],
    ['responder with clear', ['12', '--responder', 'a', '--clear-responder']],
    ['blank title', ['12', '--title', '  ']],
    ['blank responder', ['12', '--responder', ' ']],
    ['missing id', ['--title', 'x']],
    ['non-numeric id', ['abc', '--title', 'x']],
    ['zero id', ['0', '--title', 'x']],
    ['extra id', ['12', '13', '--title', 'x']],
  ])('usage error, no request: %s', async (_n, args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it('sends x-tidepool-user only when TIDEPOOL_USER is set', async () => {
    const a = setup({ env: { TIDEPOOL_USER: ' ann ' } });
    await a.run(['12', '--severity', 'SEV1']);
    expect(a.calls[0]?.user).toBe('ann');
    const b = setup();
    await b.run(['12', '--severity', 'SEV1']);
    expect(b.calls[0]?.user).toBeNull();
  });

  it('404 exits 1 naming the incident', async () => {
    const t = setup({ status: 404 });
    expect(await t.run(['12', '--title', 'x'])).toBe(1);
    expect(t.err()).toBe('error: incident 12 not found\n');
  });

  it('400 prints the API message and exits 1', async () => {
    const t = setup({ status: 400, error: 'title too long' });
    expect(await t.run(['12', '--title', 'x'])).toBe(1);
    expect(t.err()).toContain('title too long');
  });

  it('--json prints the incident', async () => {
    const t = setup();
    await t.run(['12', '--title', 'T', '--json']);
    expect(JSON.parse(t.out())).toMatchObject({ id: 12, title: 'T' });
  });
});
