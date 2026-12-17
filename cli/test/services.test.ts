import { describe, expect, it } from 'vitest';
import { servicesCommand } from '../src/commands/services.js';
import { main } from '../src/main.js';

const base = { owner_team: 'platform', priority: 1, escalation_timeout_minutes: 5 };
const active = { ...base, id: 1, name: 'Billing', archived_at: null };
const other = { ...base, owner_team: 'payments', id: 3, name: 'Ledger', archived_at: null };
const old = { ...base, id: 2, name: 'Legacy', archived_at: '2026-03-04T10:00:00.000Z' };

function setup() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let reject: { status: number; error: string } | undefined;
  const f = (async (url: string, init?: RequestInit) => {
    const path = url.replace('http://api', '');
    const method = init?.method ?? 'GET';
    if (method === 'PATCH') {
      const body = JSON.parse(String(init?.body));
      calls.push({ method, path, body });
      if (reject) return new Response(JSON.stringify({ error: reject.error }), { status: reject.status });
      return new Response(JSON.stringify({ ...(path === '/services/2' ? old : active), slo_target: 99.9, ...body }));
    }
    calls.push({ method, path });
    if (method === 'POST') {
      const id = Number(path.split('/')[2]);
      const s = id === 1 ? active : old;
      return new Response(JSON.stringify({ ...s, archived_at: path.endsWith('/archive') ? '2026-05-06T00:00:00.000Z' : null }));
    }
    if (path.endsWith('/stats')) {
      const id = Number(path.split('/')[2]);
      return new Response(JSON.stringify({
        service_id: id,
        open: { total: 2, by_severity: { SEV1: 1, SEV2: 1, SEV3: 0, SEV4: 0 } },
        created: { last_7_days: 3, last_30_days: 5 },
        last_resolved: { id: 42, resolved_at: '2026-05-01T12:00:00.000Z' },
        last_incident_at: '2026-05-02T12:00:00.000Z',
      }));
    }
    // archived=true returns every service, as the real API does.
    const q = new URL(url).searchParams;
    const all = q.get('archived') === 'true' ? [active, other, old] : [active, other];
    if (q.get('sort') === 'name') all.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id - b.id);
    const team = q.get('owner_team');
    const text = q.get('q')?.toLowerCase();
    return new Response(JSON.stringify(all.filter((s) => (team === null || s.owner_team === team) && (text === undefined || s.name.toLowerCase().includes(text)))));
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
  return { run, calls, setReject: (r: { status: number; error: string }) => (reject = r) };
}

describe('tidepool services list --team', () => {
  it('filters by team through the API', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--team', 'platform');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Billing');
    expect(r.out).not.toContain('Ledger');
    expect(calls).toEqual([{ method: 'GET', path: '/services?owner_team=platform' }]);
  });

  it('combines with --archived', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--team', 'platform', '--archived');
    expect(r.out).toContain('Legacy');
    expect(r.out).not.toContain('Billing');
    expect(calls).toEqual([{ method: 'GET', path: '/services?archived=true&owner_team=platform' }]);
  });

  it('prints JSON, [] for an unknown team', async () => {
    const { run } = setup();
    expect(JSON.parse((await run('services', 'list', '--team', 'payments', '--json')).out)).toHaveLength(1);
    expect(JSON.parse((await run('services', 'list', '--team', 'x', '--json')).out)).toEqual([]);
  });

  it('says which team had no services', async () => {
    const { run } = setup();
    expect((await run('services', 'list', '--team', 'x')).out).toBe('no services for team "x"\n');
    expect((await run('services', 'list', '--team', 'x', '--archived')).out).toBe('no archived services for team "x"\n');
  });

  it('rejects a blank or missing value without calling the API', async () => {
    const { run, calls } = setup();
    for (const args of [['--team', ''], ['--team', '  '], ['--team']]) {
      const r = await run('services', 'list', ...args);
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage: tidepool services list');
    }
    expect(calls).toEqual([]);
  });

  it('URL-encodes the team', async () => {
    const { run, calls } = setup();
    await run('services', 'list', '--team', 'a b&c');
    expect(calls[0]?.path).toBe('/services?owner_team=a+b%26c');
  });

  it('is a usage error on other subcommands', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'show', 'x', '--team', 'y');
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });
});

describe('tidepool services list --search', () => {
  it('filters by name through the API', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--search', 'bill');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Billing');
    expect(r.out).not.toContain('Ledger');
    expect(calls).toEqual([{ method: 'GET', path: '/services?q=bill' }]);
  });

  it('combines with --team and --archived', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--team', 'platform', '--archived', '--search', 'leg');
    expect(r.out).toContain('Legacy');
    expect(r.out).not.toContain('Billing');
    expect(calls[0]?.path).toBe('/services?archived=true&owner_team=platform&q=leg');
    expect(JSON.parse((await run('services', 'list', '--team', 'payments', '--search', 'bill', '--json')).out)).toEqual([]);
  });

  it('prints [] as JSON and says what matched nothing', async () => {
    const { run } = setup();
    expect(JSON.parse((await run('services', 'list', '--search', 'zzz', '--json')).out)).toEqual([]);
    expect((await run('services', 'list', '--search', ' zzz ')).out).toBe('no services matching "zzz"\n');
    expect((await run('services', 'list', '--search', 'zzz', '--team', 't', '--archived')).out).toBe('no archived services for team "t" matching "zzz"\n');
  });

  it('rejects a blank or missing value without calling the API', async () => {
    const { run, calls } = setup();
    for (const args of [['--search', ''], ['--search', '  '], ['--search']]) {
      const r = await run('services', 'list', ...args);
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage: tidepool services list');
    }
    expect(calls).toEqual([]);
  });

  it('URL-encodes the text', async () => {
    const { run, calls } = setup();
    await run('services', 'list', '--search', 'a b&c');
    expect(calls[0]?.path).toBe('/services?q=a+b%26c');
  });

  it('is a usage error on other subcommands', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'archive', 'x', '--search', 'y');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown option --search');
    expect(calls).toEqual([]);
  });
});

describe('tidepool services list --sort', () => {
  it('sends sort=name and prints rows in API order', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--sort', 'name');
    expect(r.code).toBe(0);
    expect(calls).toEqual([{ method: 'GET', path: '/services?sort=name' }]);
    expect(r.out.indexOf('Billing')).toBeLessThan(r.out.indexOf('Ledger'));
  });

  it('combines with --team, --search, --archived and --json', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'list', '--archived', '--team', 'platform', '--search', 'l', '--sort', 'name', '--json');
    expect(JSON.parse(r.out)).toEqual([old]);
    expect(calls[0]?.path).toBe('/services?archived=true&owner_team=platform&q=l&sort=name');
  });

  it('sends no sort without the flag', async () => {
    const { run, calls } = setup();
    await run('services', 'list');
    expect(calls).toEqual([{ method: 'GET', path: '/services' }]);
  });

  it('rejects other values without calling the API', async () => {
    const { run, calls } = setup();
    for (const args of [['--sort', ''], ['--sort', 'id'], ['--sort', 'Name'], ['--sort']]) {
      const r = await run('services', 'list', ...args);
      expect(r.code).toBe(2);
    }
    expect((await run('services', 'list', '--sort', 'id')).err).toContain('--sort must be "name"');
    expect(calls).toEqual([]);
  });

  it('is a usage error on other subcommands', async () => {
    const { run, calls } = setup();
    for (const args of [['show', 'x'], ['create', 'x', '--team', 't']]) {
      const r = await run('services', ...args, '--sort', 'name');
      expect(r.code).toBe(2);
      expect(r.err).toContain('unknown option --sort');
    }
    expect(calls).toEqual([]);
  });
});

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

describe('tidepool services show', () => {
  it('shows a service by id', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'show', '1');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Billing (id 1)');
    expect(r.out).toContain('Open incidents       2  (SEV1 1, SEV2 1, SEV3 0, SEV4 0)');
    expect(r.out).toContain('Created 7d / 30d     3 / 5');
    expect(r.out).toContain('Last resolved        #42 2026-05-01 12:00:00Z');
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/services/1/stats' });
  });

  it('shows a service by name, case-insensitively', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'show', 'bILLING');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Billing (id 1)');
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/services/1/stats' });
  });

  it('shows an archived service with its archived date', async () => {
    const { run } = setup();
    const r = await run('services', 'show', 'legacy');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Legacy (id 2)');
    expect(r.out).toContain('Archived             2026-03-04');
  });

  it('prints --json with service and stats', async () => {
    const { run } = setup();
    const r = await run('services', 'show', '1', '--json');
    const obj = JSON.parse(r.out);
    expect(obj.service.id).toBe(1);
    expect(obj.stats.open.total).toBe(2);
    expect(obj.stats.created.last_7_days).toBe(3);
  });

  it('shows last_resolved as dash when no incidents resolved', async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
  let reject: { status: number; error: string } | undefined;
    const f = (async (url: string, init?: RequestInit) => {
      const path = url.replace('http://api', '');
      const method = init?.method ?? 'GET';
      if (method === 'PATCH') {
      const body = JSON.parse(String(init?.body));
      calls.push({ method, path, body });
      if (reject) return new Response(JSON.stringify({ error: reject.error }), { status: reject.status });
      return new Response(JSON.stringify({ ...(path === '/services/2' ? old : active), slo_target: 99.9, ...body }));
    }
    calls.push({ method, path });
      if (path.endsWith('/stats')) {
        return new Response(JSON.stringify({
          service_id: 1,
          open: { total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } },
          created: { last_7_days: 0, last_30_days: 0 },
          last_resolved: null,
          last_incident_at: null,
        }));
      }
      return new Response(JSON.stringify([active]));
    }) as unknown as typeof fetch;
    let out = '';
    let err = '';
    const code = await main(['services', 'show', '1', '--url', 'http://api', '--tz', 'UTC'], {}, {
      commands: [servicesCommand],
      fetch: f,
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
    expect(code).toBe(0);
    expect(out).toContain('Last resolved        -');
  });

  it('rejects a missing or extra positional, and --archived', async () => {
    const { run } = setup();
    expect((await run('services', 'show')).code).toBe(2);
    expect((await run('services', 'show', '1', '2')).code).toBe(2);
    const r = await run('services', 'show', '1', '--archived');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown option --archived');
  });

  it('rejects an unknown service', async () => {
    const { run } = setup();
    const r = await run('services', 'show', 'nope');
    expect(r.code).toBe(2);
    expect(r.err).toContain('error:');
  });
});

describe('tidepool services update', () => {
  const patches = <T extends { method: string }>(calls: T[]) => calls.filter((c) => c.method === 'PATCH');

  it('sends only the given fields and prints the service', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'update', 'Billing', '--priority', '2', '--slo', '99.9');
    expect(r.code).toBe(0);
    expect(r.out).toBe('updated Billing (id 1)\n');
    expect(patches(calls)).toEqual([{ method: 'PATCH', path: '/services/1', body: { priority: 2, slo_target: 99.9 } }]);
  });

  it('maps each option to its field and trims text', async () => {
    const { run, calls } = setup();
    await run('services', 'update', 'Billing', '--name', ' Pay ', '--team', ' core ', '--escalation-timeout', '30');
    expect(patches(calls)[0]?.body).toEqual({ name: 'Pay', owner_team: 'core', escalation_timeout_minutes: 30 });
  });

  it('resolves by id and finds archived services', async () => {
    const { run, calls } = setup();
    expect((await run('services', 'update', '1', '--priority', '3')).code).toBe(0);
    expect((await run('services', 'update', 'Legacy', '--priority', '3')).out).toBe('updated Legacy (id 2)\n');
    expect(patches(calls).map((c) => c.path)).toEqual(['/services/1', '/services/2']);
  });

  it('prints the returned service with --json', async () => {
    const { run } = setup();
    const r = await run('services', 'update', 'Billing', '--priority', '4', '--json');
    expect(JSON.parse(r.out)).toMatchObject({ id: 1, priority: 4, slo_target: 99.9 });
  });

  it('needs at least one option and sends nothing', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'update', 'Billing');
    expect(r.code).toBe(2);
    expect(r.err).toContain('at least one of');
    expect(patches(calls)).toEqual([]);
  });

  it('rejects bad values and positionals with exit 2', async () => {
    const { run, calls } = setup();
    expect((await run('services', 'update', 'Billing', '--priority', 'abc')).code).toBe(2);
    expect((await run('services', 'update', 'Billing', '--slo', '')).code).toBe(2);
    expect((await run('services', 'update', 'Billing', '--name', '')).code).toBe(2);
    expect((await run('services', 'update', '--priority', '2')).code).toBe(2);
    expect((await run('services', 'update', 'a', 'b', '--priority', '2')).code).toBe(2);
    expect((await run('services', 'update', 'Nope', '--priority', '2')).code).toBe(2);
    expect(patches(calls)).toEqual([]);
  });

  it('passes API errors through with exit 1', async () => {
    const { run, setReject } = setup();
    setReject({ status: 400, error: 'priority must be between 1 and 5' });
    const r = await run('services', 'update', 'Billing', '--priority', '9');
    expect(r.code).toBe(1);
    expect(r.err).toContain('priority must be between 1 and 5');
    setReject({ status: 409, error: 'service name already in use' });
    const c = await run('services', 'update', 'Billing', '--name', 'Ledger');
    expect(c.code).toBe(1);
    expect(c.err).toContain('service name already in use');
  });

  it('rejects the update options on other subcommands, but --team still works on list', async () => {
    const { run } = setup();
    for (const sub of ['list', 'show Billing', 'archive Billing'])
      for (const flag of ['--name', '--priority', '--slo', '--escalation-timeout'])
        expect((await run('services', ...sub.split(' '), flag, '1')).code).toBe(2);
    expect((await run('services', 'show', 'Billing', '--team', 'x')).code).toBe(2);
    expect((await run('services', 'list', '--team', 'platform')).code).toBe(0);
  });
});

describe('tidepool services create', () => {
  function setup() {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    let reject: { status: number; error: string } | undefined;
    const f = (async (url: string, init?: RequestInit) => {
      const path = url.replace('http://api', '');
      const method = init?.method ?? 'GET';
      const body = method === 'POST' ? JSON.parse(String(init?.body)) : undefined;
      calls.push({ method, path, body });
      if (reject) return new Response(JSON.stringify({ error: reject.error }), { status: reject.status });
      if (method === 'POST') {
        const bodyData = body as { name?: string; owner_team?: string } | undefined;
        return new Response(JSON.stringify({ id: 99, name: bodyData?.name ?? 'NewService', owner_team: bodyData?.owner_team ?? 'newteam', priority: 1, escalation_timeout_minutes: 5, archived_at: null, slo_target: 99 }), { status: 201 });
      }
      return new Response(JSON.stringify([]));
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
    return { run, calls, setReject: (r: { status: number; error: string }) => (reject = r) };
  }

  it('creates a service and prints id and name', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'create', 'MyService', '--team', 'myteam');
    expect(r.code).toBe(0);
    expect(r.out).toBe('created MyService (id 99)\n');
    expect(calls).toEqual([{ method: 'POST', path: '/services', body: { name: 'MyService', owner_team: 'myteam' } }]);
  });

  it('--json prints the service', async () => {
    const { run } = setup();
    const r = await run('services', 'create', 'MyService', '--team', 'myteam', '--json');
    expect(r.code).toBe(0);
    const service = JSON.parse(r.out);
    expect(service.id).toBe(99);
    expect(service.name).toBe('MyService');
  });

  it('trims name and team before sending', async () => {
    const { run, calls } = setup();
    await run('services', 'create', ' TrimmedService ', '--team', ' trimmedteam ');
    expect(calls[0]?.body).toEqual({ name: 'TrimmedService', owner_team: 'trimmedteam' });
  });

  it('409 conflict exits 1 with the API message', async () => {
    const { run, setReject } = setup();
    setReject({ status: 409, error: 'service name already in use' });
    const r = await run('services', 'create', 'Billing', '--team', 'platform');
    expect(r.code).toBe(1);
    expect(r.err).toContain('service name already in use');
    expect(r.out).toBe('');
  });

  it('rejects blank or missing name without calling the API', async () => {
    const { run, calls } = setup();
    for (const args of [['create', '', '--team', 'x'], ['create', '  ', '--team', 'x'], ['create', '--team', 'x']]) {
      const r = await run('services', ...args);
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage: tidepool services create');
    }
    expect(calls).toEqual([]);
  });

  it('rejects blank or missing team without calling the API', async () => {
    const { run, calls } = setup();
    for (const args of [['create', 'Service', '--team', ''], ['create', 'Service', '--team', '  '], ['create', 'Service']]) {
      const r = await run('services', ...args);
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage: tidepool services create');
    }
    expect(calls).toEqual([]);
  });

  it('rejects an extra positional', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'create', 'Service', 'extra', '--team', 'x');
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('--team is a usage error on other subcommands', async () => {
    const { run, calls } = setup();
    const r = await run('services', 'show', 'Billing', '--team', 'x');
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });
});
