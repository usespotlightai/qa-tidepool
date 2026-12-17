import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Incident, Service } from '../src/types.js';

const svc = (id: number, name: string): Service => ({
  id,
  name,
  owner_team: 't',
  priority: 1,
  escalation_timeout_minutes: 5,
  slo_target: 99.9,
  archived_at: null,
});
const inc = (id: number, o: Partial<Incident> = {}): Incident => ({
  id,
  service_id: 1,
  title: `incident ${id}`,
  severity: 'SEV3',
  status: 'triggered',
  created_at: '2026-01-01T00:00:00Z',
  acknowledged_at: null,
  resolved_at: null,
  responder: null,
  owner_name: null,
  owner_email: null,
  tags: [],
  ...o,
});

const NOW = Date.parse('2026-01-03T01:00:00Z');

function setup(incidents: Incident[], opts: { fail?: boolean; pageSize?: number; limit429?: number } = {}) {
  let throttled = 0;
  const sleeps: number[] = [];
  const urls: URL[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    urls.push(u);
    if (opts.fail) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    if (u.pathname === '/services') return new Response(JSON.stringify([svc(1, 'Billing'), svc(2, 'search')]));
    const st = u.searchParams.get('status');
    const sid = u.searchParams.get('service_id');
    const sevs = u.searchParams.getAll('severity');
    const q = u.searchParams.get('q');
    const rows = incidents.filter(
      (i) => (!q || i.title.toLowerCase().includes(q.toLowerCase())) && (!st || i.status === st) && (!sid || i.service_id === Number(sid)) && (sevs.length === 0 || sevs.includes(i.severity)),
    );
    if (u.searchParams.get('paged') !== 'true') return new Response(JSON.stringify(rows));
    if (throttled < (opts.limit429 ?? 0) && u.searchParams.has('cursor')) {
      throttled++;
      return new Response('{}', { status: 429, headers: { 'retry-after': '2' } });
    }
    const size = opts.pageSize ?? 200;
    const from = Number(u.searchParams.get('cursor') ?? 0);
    const next = from + size < rows.length ? String(from + size) : null;
    return new Response(JSON.stringify({ items: rows.slice(from, from + size), next_cursor: next }));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => NOW,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
  const incidentCalls = () => urls.filter((u) => u.pathname === '/incidents');
  return { run, sleeps, urls, incidentCalls, out: () => outs.join(''), err: () => errs.join('') };
}

const data = [
  inc(1, { status: 'triggered', severity: 'SEV3' }),
  inc(2, { status: 'acknowledged', severity: 'SEV1', responder: 'ann', created_at: '2026-01-02T00:00:00Z' }),
  inc(3, { status: 'resolved', severity: 'SEV2', service_id: 2 }),
  inc(4, { status: 'triggered', severity: 'SEV1', created_at: '2026-01-03T00:00:00Z' }),
];

describe('incidents list', () => {
  it('fetches every page and merges the open lists', async () => {
    const many = Array.from({ length: 5 }, (_, n) => inc(n + 1, { status: n % 2 ? 'acknowledged' : 'triggered' }));
    const t = setup(many, { pageSize: 1 });
    expect(await t.run(['list', '--json'])).toBe(0);
    expect((JSON.parse(t.out()) as Incident[]).map((i) => i.id).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(t.incidentCalls().every((u) => u.searchParams.get('limit') === '200')).toBe(true);
  });

  it('retries a 429 in the middle of a walk', async () => {
    const t = setup(
      Array.from({ length: 3 }, (_, n) => inc(n + 1)),
      { pageSize: 1, limit429: 1 },
    );
    expect(await t.run(['list', '--status', 'triggered', '--json'])).toBe(0);
    expect(JSON.parse(t.out())).toHaveLength(3);
    expect(t.sleeps).toEqual([2000]);
  });

  it('defaults to open, merging two calls', async () => {
    const t = setup(data);
    expect(await t.run(['list'])).toBe(0);
    expect(t.incidentCalls().map((u) => u.searchParams.get('status')).sort()).toEqual(['acknowledged', 'triggered']);
    const lines = t.out().trim().split('\n');
    expect(lines[0]).toMatch(/^ID\s+SEV\s+STATUS\s+SERVICE\s+RESPONDER\s+AGE\/CREATED\s+TITLE$/);
    expect(lines).toHaveLength(4);
    expect(t.out()).not.toContain('resolved');
    expect(lines[1]).toContain('Billing');
    expect(lines[2]).toContain('ann');
  });

  it('sends repeated severity params and returns the union', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--status', 'all', '--severity', 'SEV1', '--severity', 'SEV2', '--severity', 'SEV1', '--json'])).toBe(0);
    const calls = t.incidentCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.getAll('severity')).toEqual(['SEV1', 'SEV2']);
    expect((JSON.parse(t.out()) as Incident[]).map((i) => i.severity).sort()).toEqual(['SEV1', 'SEV1', 'SEV2']);
  });

  it('sends a lone --severity as one param', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--status', 'all', '--severity', 'SEV3'])).toBe(0);
    expect(t.incidentCalls()[0]!.searchParams.getAll('severity')).toEqual(['SEV3']);
  });

  it('applies severity to both requests of the open status', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--severity', 'SEV1', '--severity', 'SEV3'])).toBe(0);
    const calls = t.incidentCalls();
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.searchParams.getAll('severity')).toEqual(['SEV1', 'SEV3']);
  });

  it('exits 2 when one of several severities is invalid', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--severity', 'SEV1', '--severity', 'SEV9'])).toBe(2);
    expect(t.err()).toContain('invalid --severity "SEV9"');
    expect(t.incidentCalls()).toHaveLength(0);
  });

  it('sorts by severity then newest first', async () => {
    const t = setup(data);
    await t.run(['list']);
    const ids = t.out().trim().split('\n').slice(1).map((l) => l.split(/\s+/)[0]);
    expect(ids).toEqual(['4', '2', '1']);
  });

  it('shows a relative age measured by the injected clock', async () => {
    const t = setup([
      inc(1, { created_at: '2026-01-03T00:59:18Z', severity: 'SEV1' }),
      inc(2, { created_at: '2026-01-03T00:53:00Z', severity: 'SEV2' }),
      inc(3, { created_at: '2026-01-02T22:00:00Z', severity: 'SEV3' }),
      inc(4, { created_at: '2026-01-01T01:00:00Z', severity: 'SEV4' }),
    ]);
    await t.run(['list']);
    const ages = t.out().trim().split('\n').slice(1).map((l) => l.split(/\s+/)[5]);
    expect(ages).toEqual(['42s', '7m', '3h', '2d']);
  });

  it('clamps a future created_at to 0s and shows an unparseable one as is', async () => {
    const t = setup([
      inc(1, { created_at: '2026-01-04T00:00:00Z' }),
      inc(2, { created_at: 'garbage', severity: 'SEV4' }),
    ]);
    await t.run(['list']);
    const rows = t.out().trim().split('\n').slice(1);
    expect(rows[0]).toMatch(/\s0s\s/);
    expect(rows[1]).toMatch(/\sgarbage\s/);
  });

  it('keeps the full timestamp in --json', async () => {
    const t = setup(data);
    await t.run(['list', '--json']);
    expect((JSON.parse(t.out()) as Incident[])[0]?.created_at).toBe('2026-01-03T00:00:00Z');
  });

  it('sends a single status as is', async () => {
    const t = setup(data);
    await t.run(['list', '--status', 'resolved']);
    expect(t.incidentCalls()).toHaveLength(1);
    expect(t.incidentCalls()[0]?.searchParams.get('status')).toBe('resolved');
    expect(t.out()).toContain('search');
  });

  it('sends no status for all', async () => {
    const t = setup(data);
    await t.run(['list', '--status', 'all']);
    expect(t.incidentCalls()).toHaveLength(1);
    expect(t.incidentCalls()[0]?.searchParams.has('status')).toBe(false);
    expect(t.out().trim().split('\n')).toHaveLength(5);
  });

  it('filters by service name and by id', async () => {
    for (const ref of ['search', '2']) {
      const t = setup(data);
      expect(await t.run(['list', '--status', 'all', '--service', ref])).toBe(0);
      expect(t.incidentCalls()[0]?.searchParams.get('service_id')).toBe('2');
    }
  });

  it('rejects an unknown service with exit 2', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--service', 'nope'])).toBe(2);
    expect(t.err()).toContain('unknown service');
  });

  it('puts severity in the query string', async () => {
    const t = setup(data);
    await t.run(['list', '--severity', 'SEV1']);
    expect(t.incidentCalls().every((u) => u.searchParams.get('severity') === 'SEV1')).toBe(true);
  });

  it('prints no incidents when empty', async () => {
    const t = setup([]);
    expect(await t.run(['list'])).toBe(0);
    expect(t.out()).toBe('no incidents\n');
  });

  it('prints the merged array with --json', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--json'])).toBe(0);
    const parsed = JSON.parse(t.out()) as Incident[];
    expect(parsed.map((i) => i.id)).toEqual([4, 2, 1]);
    expect(t.out()).not.toContain('AGE/CREATED');
  });

  it('gives exit 2 for bad values and unknown flags', async () => {
    const a = setup(data);
    expect(await a.run(['list', '--status', 'bogus'])).toBe(2);
    expect(a.err()).toContain('triggered, acknowledged, resolved, open, all');
    const b = setup(data);
    expect(await b.run(['list', '--severity', 'SEV9'])).toBe(2);
    expect(b.err()).toContain('SEV1, SEV2, SEV3, SEV4');
    const c = setup(data);
    expect(await c.run(['list', '--nope'])).toBe(2);
    expect(c.urls).toHaveLength(0);
  });

  it('accepts --url after the subcommand', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--url', 'http://api'])).toBe(0);
  });

  it('gives exit 1 on an API error', async () => {
    const t = setup(data, { fail: true });
    expect(await t.run(['list'])).toBe(1);
    expect(t.err()).toContain('boom');
  });
});

describe('incidents dispatcher', () => {
  it('prints usage with no subcommand', async () => {
    const t = setup(data);
    expect(await t.run([])).toBe(0);
    expect(t.out()).toContain('tidepool incidents list');
  });

  it('rejects an unknown subcommand with exit 2', async () => {
    const t = setup(data);
    expect(await t.run(['frobnicate'])).toBe(2);
    expect(t.err()).toContain('unknown subcommand');
  });

  it('passes --responder and --unassigned on every open fan-out call', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--responder', 'ann'])).toBe(0);
    expect(t.incidentCalls().map((u) => u.searchParams.get('responder'))).toEqual(['ann', 'ann']);
    const u = setup(data);
    expect(await u.run(['list', '--unassigned', '--status', 'all'])).toBe(0);
    expect(u.incidentCalls().map((x) => x.searchParams.get('unassigned'))).toEqual(['true']);
  });

  it('sends --owner on every open fan-out call', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--owner', 'Ann@Example.com'])).toBe(0);
    expect(t.incidentCalls().map((u) => u.searchParams.get('owner'))).toEqual(['Ann@Example.com', 'Ann@Example.com']);
    expect(t.incidentCalls().map((u) => u.searchParams.get('status')).sort()).toEqual(['acknowledged', 'triggered']);
  });

  it('sends --owner with a single status', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--owner', 'ann@example.com', '--status', 'all'])).toBe(0);
    expect(t.incidentCalls()).toHaveLength(1);
    expect(t.incidentCalls()[0]?.searchParams.get('owner')).toBe('ann@example.com');
  });

  it('combines --owner with --responder', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--owner', 'ann@example.com', '--responder', 'bob', '--status', 'all'])).toBe(0);
    expect(t.incidentCalls()).toHaveLength(1);
    expect(t.incidentCalls()[0]?.searchParams.get('owner')).toBe('ann@example.com');
    expect(t.incidentCalls()[0]?.searchParams.get('responder')).toBe('bob');
  });

  it('combines --owner with --unassigned', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--owner', 'ann@example.com', '--unassigned', '--status', 'all'])).toBe(0);
    expect(t.incidentCalls()).toHaveLength(1);
    expect(t.incidentCalls()[0]?.searchParams.get('owner')).toBe('ann@example.com');
    expect(t.incidentCalls()[0]?.searchParams.get('unassigned')).toBe('true');
  });

  it('rejects a blank --owner before any request', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--owner', ' '])).toBe(2);
    expect(t.err()).toContain('--owner must not be blank');
    expect(t.urls).toHaveLength(0);
  });

  it('rejects --responder with --unassigned, and a blank --responder, before any request', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--responder', 'ann', '--unassigned'])).not.toBe(0);
    expect(await t.run(['list', '--responder', ' '])).not.toBe(0);
    expect(t.urls).toEqual([]);
  });

  it('treats --assignee as a deprecated alias of --responder', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--assignee', 'ann'])).toBe(0);
    expect(t.incidentCalls().map((u) => u.searchParams.get('responder'))).toEqual(['ann', 'ann']);
    expect(t.err()).toContain('--assignee is deprecated');
    const u = setup(data);
    expect(await u.run(['list', '--responder', 'ann', '--assignee', 'bob'])).not.toBe(0);
    expect(u.urls).toEqual([]);
  });

  it('sends repeated --tag to both open-status calls', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--tag', 'a', '--tag', ' b '])).toBe(0);
    const calls = t.incidentCalls();
    expect(calls).toHaveLength(2);
    for (const u of calls) expect(u.searchParams.getAll('tag')).toEqual(['a', 'b']);
  });

  it('sends a single --tag with a non-open status', async () => {
    const t = setup(data);
    await t.run(['list', '--status', 'resolved', '--tag', 'a']);
    expect(t.incidentCalls().map((u) => u.searchParams.getAll('tag'))).toEqual([['a']]);
  });

  it('rejects a blank --tag before any request', async () => {
    const t = setup(data);
    expect(await t.run(['list', '--tag', ' '])).toBe(2);
    expect(t.err()).toContain('--tag must not be blank');
    expect(t.urls).toHaveLength(0);
  });

  describe('--since', () => {
    const after = (t: ReturnType<typeof setup>) => t.incidentCalls().map((u) => u.searchParams.get('created_after'));

    it('turns a duration into a cutoff from the injected clock, on both open calls', async () => {
      const t = setup(data);
      expect(await t.run(['list', '--since', '7d'])).toBe(0);
      expect(after(t)).toEqual(['2025-12-27T01:00:00.000Z', '2025-12-27T01:00:00.000Z']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('status')).sort()).toEqual(['acknowledged', 'triggered']);
    });

    it('treats a bare date as the start of that UTC day', async () => {
      const t = setup(data);
      await t.run(['list', '--since', '2026-01-01', '--status', 'all']);
      expect(after(t)).toEqual(['2026-01-01T00:00:00.000Z']);
    });

    it('normalises an ISO value with an offset to UTC (the + is encoded)', async () => {
      const t = setup(data);
      await t.run(['list', '--since', '2026-01-01T02:00:00+02:00', '--status', 'resolved']);
      expect(after(t)).toEqual(['2026-01-01T00:00:00.000Z']);
    });

    it('sends nothing without --since', async () => {
      const t = setup(data);
      await t.run(['list', '--status', 'all']);
      expect(after(t)).toEqual([null]);
    });

    it.each(['bogus', '0d', '7x', '2026-02-30', '2026-01-01T00:00:00', ''])('rejects %j with exit 2', async (v) => {
      const t = setup(data);
      expect(await t.run(['list', '--since', v])).toBe(2);
      expect(t.incidentCalls()).toHaveLength(0);
    });
  });

  describe('--until', () => {
    const before = (t: ReturnType<typeof setup>) => t.incidentCalls().map((u) => u.searchParams.get('created_before'));

    it('turns a duration into a cutoff from the injected clock, on both open calls', async () => {
      const t = setup(data);
      expect(await t.run(['list', '--until', '7d'])).toBe(0);
      expect(before(t)).toEqual(['2025-12-27T01:00:00.000Z', '2025-12-27T01:00:00.000Z']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('status')).sort()).toEqual(['acknowledged', 'triggered']);
    });

    it('treats a bare date as the end of that UTC day', async () => {
      const t = setup(data);
      await t.run(['list', '--until', '2026-01-31', '--status', 'all']);
      expect(before(t)).toEqual(['2026-01-31T23:59:59.999Z']);
    });

    it('normalises an ISO value with an offset to UTC (the + is encoded)', async () => {
      const t = setup(data);
      await t.run(['list', '--until', '2026-01-02T02:00:00+02:00', '--status', 'resolved']);
      expect(before(t)).toEqual(['2026-01-02T00:00:00.000Z']);
    });

    it('sends nothing without --until', async () => {
      const t = setup(data);
      await t.run(['list', '--status', 'all']);
      expect(before(t)).toEqual([null]);
    });

    it('sends both created_after and created_before', async () => {
      const t = setup(data);
      await t.run(['list', '--since', '2026-01-01', '--until', '2026-01-31', '--status', 'all']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('created_after'))).toEqual(['2026-01-01T00:00:00.000Z']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('created_before'))).toEqual(['2026-01-31T23:59:59.999Z']);
    });

    it('rejects --until earlier than --since with exit 2', async () => {
      const t = setup(data);
      expect(await t.run(['list', '--since', '2026-01-31', '--until', '2026-01-01', '--status', 'all'])).toBe(2);
      expect(t.err()).toContain('--until must not be earlier than --since');
      expect(t.incidentCalls()).toHaveLength(0);
    });

    it('rejects a duration pair if --until is earlier', async () => {
      const t = setup(data);
      expect(await t.run(['list', '--since', '1d', '--until', '7d'])).toBe(2);
      expect(t.err()).toContain('--until must not be earlier than --since');
      expect(t.incidentCalls()).toHaveLength(0);
    });

    it('accepts equal bounds', async () => {
      const t = setup(data);
      await t.run(['list', '--since', '2026-01-05', '--until', '2026-01-05', '--status', 'all']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('created_after'))).toEqual(['2026-01-05T00:00:00.000Z']);
      expect(t.incidentCalls().map((u) => u.searchParams.get('created_before'))).toEqual(['2026-01-05T23:59:59.999Z']);
    });

    it.each(['bogus', '0d', '7x', '2026-02-30', '2026-01-01T00:00:00', ''])('rejects %j with exit 2', async (v) => {
      const t = setup(data);
      expect(await t.run(['list', '--until', v])).toBe(2);
      expect(t.incidentCalls()).toHaveLength(0);
    });
  });
});

describe('incidents list --limit', () => {
  // Array order stands in for the API's newest-first order.
  const newestFirst = Array.from({ length: 5 }, (_, n) =>
    inc(5 - n, { severity: n === 4 ? 'SEV1' : 'SEV3', created_at: `2026-01-0${5 - n}T00:00:00Z` }),
  );

  it('stops paging after n and notes on stderr that more match', async () => {
    const t = setup(newestFirst, { pageSize: 1 });
    expect(await t.run(['list', '--status', 'triggered', '--limit', '2', '--json'])).toBe(0);
    expect(t.incidentCalls()).toHaveLength(3);
    expect((JSON.parse(t.out()) as Incident[]).map((i) => i.id)).toEqual([5, 4]);
    expect(t.err()).toBe('showing newest 2 incidents; more match\n');
  });

  it('shows the newest n in severity order', async () => {
    const t = setup(newestFirst);
    expect(await t.run(['list', '--status', 'triggered', '--limit', '4'])).toBe(0);
    const ids = t.out().trim().split('\n').slice(1).map((l) => l.split(/\s+/)[0]);
    expect(ids).toEqual(['5', '4', '3', '2']);
  });

  it('prints no notice when n equals or exceeds the match count', async () => {
    for (const n of ['5', '9']) {
      const t = setup(newestFirst);
      expect(await t.run(['list', '--status', 'triggered', '--limit', n, '--json'])).toBe(0);
      expect(JSON.parse(t.out())).toHaveLength(5);
      expect(t.err()).toBe('');
    }
  });

  it('sizes the page to n + 1, capped at 200', async () => {
    const a = setup(newestFirst);
    await a.run(['list', '--status', 'all', '--limit', '3']);
    expect(a.incidentCalls()[0]!.searchParams.get('limit')).toBe('4');
    expect(a.incidentCalls()[0]!.searchParams.has('max')).toBe(false);
    const b = setup(newestFirst);
    await b.run(['list', '--status', 'all', '--limit', '500']);
    expect(b.incidentCalls()[0]!.searchParams.get('limit')).toBe('200');
  });

  it('keeps the newest n across the triggered and acknowledged lists', async () => {
    const mixed = [
      inc(6, { status: 'triggered', created_at: '2026-01-06T00:00:00Z' }),
      inc(5, { status: 'acknowledged', created_at: '2026-01-05T00:00:00Z' }),
      inc(4, { status: 'acknowledged', created_at: '2026-01-04T00:00:00Z' }),
      inc(3, { status: 'triggered', created_at: '2026-01-03T00:00:00Z' }),
    ];
    const t = setup(mixed);
    expect(await t.run(['list', '--limit', '2', '--json'])).toBe(0);
    expect((JSON.parse(t.out()) as Incident[]).map((i) => i.id)).toEqual([6, 5]);
    expect(t.err()).toContain('more match');
  });

  it.each(['0', '-1', '1.5', 'abc', ''])('rejects --limit %j with exit 2 and no fetch', async (v) => {
    const t = setup(data);
    expect(await t.run(['list', `--limit=${v}`])).toBe(2);
    expect(t.err()).toContain('--limit must be a positive integer');
    expect(t.urls).toHaveLength(0);
  });
  describe('--search', () => {
    const titled = [
      inc(1, { title: 'DB connection pool exhausted', severity: 'SEV1' }),
      inc(2, { title: 'Checkout down', severity: 'SEV2' }),
      inc(3, { title: 'db replica lag 100% busy', status: 'acknowledged', service_id: 2, tags: ['x'] }),
    ];

    it('sends the trimmed text as q on both open calls and matches case-insensitively', async () => {
      const t = setup(titled);
      expect(await t.run(['list', '--search', '  db ', '--json'])).toBe(0);
      expect(t.incidentCalls().map((u) => u.searchParams.get('q'))).toEqual(['db', 'db']);
      expect((JSON.parse(t.out()) as Incident[]).map((i) => i.id).sort()).toEqual([1, 3]);
    });

    it('combines with other filters', async () => {
      const t = setup(titled);
      expect(await t.run(['list', '--search', 'DB', '--severity', 'SEV1', '--status', 'all', '--json'])).toBe(0);
      expect((JSON.parse(t.out()) as Incident[]).map((i) => i.id)).toEqual([1]);
      const t2 = setup(titled);
      expect(await t2.run(['list', '--search', 'db', '--service', 'search', '--json'])).toBe(0);
      expect((JSON.parse(t2.out()) as Incident[]).map((i) => i.id)).toEqual([3]);
    });

    it('prints no incidents when nothing matches', async () => {
      const t = setup(titled);
      expect(await t.run(['list', '--search', 'zzz'])).toBe(0);
      expect(t.out()).toBe('no incidents\n');
    });

    it('sends % URL-encoded and unchanged', async () => {
      const t = setup(titled);
      expect(await t.run(['list', '--search', '100%', '--status', 'all'])).toBe(0);
      expect(t.incidentCalls()[0]?.search).toContain('q=100%25');
      expect(t.incidentCalls()[0]?.searchParams.get('q')).toBe('100%');
    });

    it.each([[['--search', '']], [['--search', '   ']], [['--search', 'x'.repeat(201)]], [['--search', 'a', '--search', 'b']]])(
      'rejects %j with exit 2 and no fetch',
      async (args) => {
        const t = setup(titled);
        expect(await t.run(['list', ...args])).toBe(2);
        expect(t.err()).toContain('--search');
        expect(t.urls).toHaveLength(0);
      },
    );
  });
});
