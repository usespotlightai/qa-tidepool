import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown };

function setup(opts: { watchers?: string[]; getStatus?: number; putStatus?: number; putError?: string } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  let watchers = opts.watchers ?? [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: new URL(String(input)).pathname, body });
    if (method === 'GET' && opts.getStatus) return new Response(JSON.stringify({ error: 'incident not found' }), { status: opts.getStatus });
    if (method === 'PUT') {
      if (opts.putStatus) return new Response(JSON.stringify({ error: opts.putError }), { status: opts.putStatus });
      watchers = (body as { watchers: string[] }).watchers;
    }
    return new Response(JSON.stringify({ id: 12, title: 't', tags: [], watchers }));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'watch', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool incidents watch', () => {
  it('adds watchers with a GET then a PUT', async () => {
    const t = setup({ watchers: ['a@x.io'] });
    expect(await t.run(['12', ' b@x.io ', 'A@X.io'])).toBe(0);
    expect(t.calls).toEqual([
      { method: 'GET', path: '/incidents/12', body: undefined },
      { method: 'PUT', path: '/incidents/12/watchers', body: { watchers: ['a@x.io', 'b@x.io'] } },
    ]);
    expect(t.out()).toBe('#12 watchers: a@x.io, b@x.io\n');
  });

  it('does not PUT when the email is already a watcher', async () => {
    const t = setup({ watchers: ['a@x.io'] });
    expect(await t.run(['12', 'A@X.IO'])).toBe(0);
    expect(t.calls.map((c) => c.method)).toEqual(['GET']);
    expect(t.out()).toBe('#12 watchers: a@x.io\n');
  });

  it('--remove drops the email case-insensitively', async () => {
    const t = setup({ watchers: ['a@x.io', 'b@x.io'] });
    expect(await t.run(['12', 'B@x.io', '--remove'])).toBe(0);
    expect(t.calls[1]?.body).toEqual({ watchers: ['a@x.io'] });
    expect(t.out()).toBe('#12 watchers: a@x.io\n');
  });

  it('--remove of a non-watcher does not PUT', async () => {
    const t = setup({ watchers: ['a@x.io'] });
    expect(await t.run(['12', 'z@x.io', '--remove'])).toBe(0);
    expect(t.calls.map((c) => c.method)).toEqual(['GET']);
    expect(t.out()).toBe('#12 watchers: a@x.io\n');
  });

  it('prints (none) after removing the last watcher', async () => {
    const t = setup({ watchers: ['a@x.io'] });
    await t.run(['12', 'a@x.io', '--remove']);
    expect(t.out()).toBe('#12 watchers: (none)\n');
  });

  it('--json prints the incident', async () => {
    const t = setup();
    await t.run(['12', 'a@x.io', '--json']);
    expect(JSON.parse(t.out())).toMatchObject({ id: 12, watchers: ['a@x.io'] });
  });

  it.each([[[]], [['12']], [['abc', 'a@x.io']], [['0', 'a@x.io']]])('usage error for %j', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.err()).toContain('usage: tidepool incidents watch');
    expect(t.calls).toEqual([]);
  });

  it('reports an unknown incident', async () => {
    const t = setup({ getStatus: 404 });
    expect(await t.run(['12', 'a@x.io'])).toBe(1);
    expect(t.err()).toBe('error: incident 12 not found\n');
  });

  it('passes an API refusal through', async () => {
    const t = setup({ putStatus: 400, putError: 'invalid request: watchers' });
    expect(await t.run(['12', 'bad'])).toBe(1);
    expect(t.err()).toContain('invalid request: watchers');
  });
});
