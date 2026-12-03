import { describe, expect, it } from 'vitest';
import { servicesCommand } from '../src/commands/services.js';
import { main } from '../src/main.js';

const base = { owner_team: 'platform', priority: 1, escalation_timeout_minutes: 5 };
const active = { ...base, id: 1, name: 'Billing', archived_at: null };
const old = { ...base, id: 2, name: 'Legacy', archived_at: '2026-03-04T10:00:00.000Z' };

function setup() {
  const calls: { method: string; path: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const path = url.replace('http://api', '');
    const method = init?.method ?? 'GET';
    calls.push({ method, path });
    if (method === 'POST') {
      const id = Number(path.split('/')[2]);
      const s = id === 1 ? active : old;
      return new Response(JSON.stringify({ ...s, archived_at: path.endsWith('/archive') ? '2026-05-06T00:00:00.000Z' : null }));
    }
    // archived=true returns every service, as the real API does.
    return new Response(JSON.stringify(path.includes('archived=true') ? [active, old] : [active]));
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main([...argv, '--url', 'http://api', '--tz', 'UTC'], {}, {
      commands: [servicesCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    return { code, out, err };
  };
  return { run, calls };
}

describe('tidepool services list', () => {
  it('lists active services only by default', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Billing');
    expect(r.out).not.toContain('Legacy');
    expect(calls).toEqual([{ method: 'GET', path: '/services' }]);
  });

  it('--archived shows only archived services', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--archived');
    expect(r.out).toContain('Legacy');
    expect(r.out).toContain('2026-03-04');
    expect(r.out).not.toContain('Billing');
    expect(calls).toEqual([{ method: 'GET', path: '/services?archived=true' }]);
  });

  it('--json prints the array', async () => {
    const { run } = setup();
    expect(JSON.parse((await run('services', 'list', '--archived', '--json')).out)).toEqual([old]);
  });

  it('rejects a positional', async () => {
    const { run } = setup();
    expect((await run('services', 'list', 'x')).code).toBe(2);
  });
});

describe('tidepool services archive', () => {
  it('archives by id', async () => {
    const { run, calls } = setup();
    expect(await run('services', 'archive', '1')).toEqual({ code: 0, out: 'archived Billing (id 1)\n', err: '' });
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/services/1/archive' });
  });

  it('archives by name, case-insensitively', async () => {
    const { run, calls } = setup();
    expect((await run('services', 'archive', 'bILLING')).out).toBe('archived Billing (id 1)\n');
    expect(calls.at(-1)?.path).toBe('/services/1/archive');
  });

  it('does not POST for an already archived service', async () => {
    const { run, calls } = setup();
    expect(await run('services', 'archive', 'Legacy')).toEqual({ code: 0, out: 'Legacy is already archived\n', err: '' });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('prints the service with --json', async () => {
    const { run } = setup();
    expect(JSON.parse((await run('services', 'archive', '1', '--json')).out).id).toBe(1);
  });

  it('rejects an unknown service, a missing or extra positional, and --archived', async () => {
    const { run } = setup();
    expect((await run('services', 'archive', 'nope')).code).toBe(2);
    expect((await run('services', 'archive')).code).toBe(2);
    expect((await run('services', 'archive', '1', '2')).code).toBe(2);
    const r = await run('services', 'archive', '1', '--archived');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown option --archived');
  });
});

describe('tidepool services unarchive', () => {
  it('finds an archived service by name and unarchives it', async () => {
    const { run, calls } = setup();
    expect(await run('services', 'unarchive', 'legacy')).toEqual({ code: 0, out: 'unarchived Legacy (id 2)\n', err: '' });
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/services/2/unarchive' });
  });

  it('does not POST for a service that is not archived', async () => {
    const { run, calls } = setup();
    expect((await run('services', 'unarchive', '1')).out).toBe('Billing is not archived\n');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
