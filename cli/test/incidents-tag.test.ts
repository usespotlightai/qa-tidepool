import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown };

function setup(opts: { status?: number; error?: string } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body });
    if (opts.status) return new Response(JSON.stringify({ error: opts.error ?? 'incident not found' }), { status: opts.status });
    const b = body as { tags?: string[]; add?: string[] };
    return new Response(JSON.stringify({ id: 12, title: 't', tags: b.tags ?? b.add ?? [] }));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'tag', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool incidents tag', () => {
  it('replaces the tags', async () => {
    const t = setup();
    expect(await t.run(['12', 'a', 'b'])).toBe(0);
    expect(t.calls).toEqual([{ method: 'PUT', path: '/incidents/12/tags', body: { tags: ['a', 'b'] } }]);
    expect(t.out()).toBe('#12 tags: a, b\n');
  });

  it('--clear sends an empty set', async () => {
    const t = setup();
    expect(await t.run(['12', '--clear'])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ tags: [] });
    expect(t.out()).toBe('#12 tags: (none)\n');
  });

  it('--add and --remove send a PATCH delta', async () => {
    const t = setup();
    expect(await t.run(['12', '--add', 'a', '--add', 'b', '--remove', 'c'])).toBe(0);
    expect(t.calls).toEqual([{ method: 'PATCH', path: '/incidents/12/tags', body: { add: ['a', 'b'], remove: ['c'] } }]);
    expect(t.out()).toBe('#12 tags: a, b\n');
  });

  it('--remove alone omits add', async () => {
    const t = setup();
    expect(await t.run(['12', '--remove', 'c'])).toBe(0);
    expect(t.calls[0]).toEqual({ method: 'PATCH', path: '/incidents/12/tags', body: { remove: ['c'] } });
  });

  it.each([
    [['12', 'x', '--add', 'a']],
    [['12', '--clear', '--add', 'a']],
    [['12', '--add', 'a', '--remove', 'a']],
    [['12', '--add', ' ']],
    [['12', '--remove', '']],
  ])('usage error for %j', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.calls).toHaveLength(0);
  });

  it('--json prints the incident', async () => {
    const t = setup();
    await t.run(['12', 'a', '--json']);
    expect(JSON.parse(t.out())).toMatchObject({ id: 12, tags: ['a'] });
  });

  it.each([[['12']], [['12', 'a', '--clear']], [[]], [['abc', 'a']], [['0', 'a']]])('usage error for %j', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.err()).toContain('usage: tidepool incidents tag');
    expect(t.calls).toHaveLength(0);
  });

  it('reports a missing incident', async () => {
    const t = setup({ status: 404 });
    expect(await t.run(['12', 'a'])).toBe(1);
    expect(t.err()).toBe('error: incident 12 not found\n');
  });

  it('passes an API 400 message through', async () => {
    const t = setup({ status: 400, error: 'tags: invalid tag' });
    expect(await t.run(['12', 'A'])).toBe(1);
    expect(t.err()).toContain('tags: invalid tag');
  });
});
