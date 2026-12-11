import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';

type Call = { method: string; path: string; body: unknown };

function setup(opts: { status?: number; error?: string; owner_name?: string; owner_email?: string } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body });
    if (opts.status)
      return new Response(JSON.stringify({ error: opts.error ?? 'incident not found' }), { status: opts.status });
    return new Response(
      JSON.stringify({
        id: 12,
        title: 't',
        owner_name: opts.owner_name ?? body?.name ?? null,
        owner_email: opts.owner_email ?? body?.email ?? null,
      }),
    );
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'owner', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool incidents owner', () => {
  it('sets the owner', async () => {
    const t = setup({ owner_name: 'Alice', owner_email: 'alice@example.com' });
    expect(await t.run(['12', '--name', 'Alice', '--email', 'alice@example.com'])).toBe(0);
    expect(t.calls).toEqual([
      { method: 'PATCH', path: '/incidents/12/owner', body: { name: 'Alice', email: 'alice@example.com' } },
    ]);
    expect(t.out()).toBe('#12 owner: Alice <alice@example.com>\n');
  });

  it('--clear sends null', async () => {
    const t = setup();
    expect(await t.run(['12', '--clear'])).toBe(0);
    expect(t.calls[0]?.body).toBeNull();
    expect(t.out()).toBe('#12 owner: (none)\n');
  });

  it('trims name and email', async () => {
    const t = setup({ owner_name: 'Bob', owner_email: 'bob@example.com' });
    expect(await t.run(['12', '--name', '  Bob  ', '--email', '  bob@example.com  '])).toBe(0);
    expect(t.calls[0]?.body).toEqual({ name: 'Bob', email: 'bob@example.com' });
  });

  it('--json prints the incident', async () => {
    const t = setup({ owner_name: 'Alice', owner_email: 'alice@example.com' });
    await t.run(['12', '--name', 'Alice', '--email', 'alice@example.com', '--json']);
    expect(JSON.parse(t.out())).toMatchObject({ id: 12, owner_name: 'Alice', owner_email: 'alice@example.com' });
  });

  it.each([
    [['12']],
    [['12', '--name', 'Alice']],
    [['12', '--email', 'alice@example.com']],
    [['12', '--clear', '--name', 'Alice']],
    [['12', '--clear', '--email', 'alice@example.com']],
    [['12', '--name', '', '--email', 'alice@example.com']],
    [['12', '--name', 'Alice', '--email', '']],
    [[]],
    [['abc', '--name', 'Alice', '--email', 'alice@example.com']],
    [['0', '--name', 'Alice', '--email', 'alice@example.com']],
  ])('usage error for %j', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.err()).toContain('usage: tidepool incidents owner');
    expect(t.calls).toHaveLength(0);
  });

  it('reports a missing incident', async () => {
    const t = setup({ status: 404 });
    expect(await t.run(['12', '--name', 'Alice', '--email', 'alice@example.com'])).toBe(1);
    expect(t.err()).toBe('error: incident 12 not found\n');
  });

  it('passes an API 400 message through', async () => {
    const t = setup({ status: 400, error: 'email: invalid email' });
    expect(await t.run(['12', '--name', 'Alice', '--email', 'alice@example.com'])).toBe(1);
    expect(t.err()).toContain('email: invalid email');
  });
});
