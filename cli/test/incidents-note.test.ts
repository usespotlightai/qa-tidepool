import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown };

function setup(opts: { status?: number; tty?: boolean; stdin?: string; env?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body });
    if (opts.status && opts.status >= 400) {
      return new Response(JSON.stringify({ error: 'incident not found' }), { status: opts.status });
    }
    return new Response(
      JSON.stringify({ id: 5, incident_id: 12, kind: 'note', body: body.body, author: body.author ?? null, created_at: '2026-01-01T10:20:30Z' }),
      { status: 201 },
    );
  }) as typeof fetch;
  const stdin = Object.assign(
    (async function* () {
      if (opts.stdin !== undefined) yield Buffer.from(opts.stdin);
    })(),
    { isTTY: opts.tty ?? false },
  );
  const run = (args: string[]) =>
    main(['incidents', 'note', ...args], { TIDEPOOL_URL: 'http://api', ...opts.env }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
      stdin,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool incidents note', () => {
  it('posts only {body} without an author', async () => {
    const t = setup();
    expect(await t.run(['12', 'disk', 'is', 'full'])).toBe(0);
    expect(t.calls).toEqual([{ method: 'POST', path: '/incidents/12/timeline', body: { body: 'disk is full' } }]);
    expect(t.out()).toContain('added note to #12');
    expect(t.out()).toContain('2026-01-01 10:20:30Z');
  });

  it('posts {body, author} with --author', async () => {
    const t = setup();
    expect(await t.run(['12', 'hi', '--author', 'ann'])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ body: 'hi', author: 'ann' });
  });

  it('defaults the author to TIDEPOOL_AUTHOR; --author overrides it', async () => {
    const a = setup({ env: { TIDEPOOL_AUTHOR: 'bob' } });
    await a.run(['12', 'hi']);
    expect(a.calls[0]?.body).toEqual({ body: 'hi', author: 'bob' });
    const b = setup({ env: { TIDEPOOL_AUTHOR: 'bob' } });
    await b.run(['12', 'hi', '--author', 'ann']);
    expect(b.calls[0]?.body).toEqual({ body: 'hi', author: 'ann' });
  });

  it('reads the body from stdin for "-" and strips the trailing newline', async () => {
    const t = setup({ stdin: 'line1\nline2\n' });
    expect(await t.run(['12', '-'])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ body: 'line1\nline2' });
  });

  it('reads stdin when text is absent and stdin is not a TTY', async () => {
    const t = setup({ stdin: 'piped\n' });
    expect(await t.run(['12'])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ body: 'piped' });
  });

  it('is a usage error without an id, or with a bad id, and makes no request', async () => {
    const t = setup();
    expect(await t.run([])).toBe(2);
    expect(await t.run(['abc', 'hi'])).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it('is a usage error for empty text and makes no request', async () => {
    const a = setup();
    expect(await a.run(['12', '  '])).toBe(2);
    expect(a.calls).toEqual([]);
    const b = setup({ stdin: '\n' });
    expect(await b.run(['12', '-'])).toBe(2);
    expect(b.calls).toEqual([]);
    const c = setup({ tty: true });
    expect(await c.run(['12'])).toBe(2);
    expect(c.calls).toEqual([]);
    expect(c.err()).toMatch(/^error: usage: tidepool incidents note .*\n$/);
    expect(c.err().trim().split('\n')).toHaveLength(1);
  });

  it('exits 1 on a 404', async () => {
    const t = setup({ status: 404 });
    expect(await t.run(['99', 'hi'])).toBe(1);
    expect(t.err()).toBe('error: incident 99 not found\n');
  });

  it('--json prints the created entry', async () => {
    const t = setup();
    expect(await t.run(['12', 'hi', '--json'])).toBe(0);
    expect(JSON.parse(t.out())).toMatchObject({ id: 5, incident_id: 12, body: 'hi', author: null });
  });
});
