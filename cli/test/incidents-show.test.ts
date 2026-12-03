import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Escalation, Incident, TimelineEntry } from '../src/types.js';

const incident: Incident = {
  id: 12,
  service_id: 1,
  title: 'Payments failing',
  severity: 'SEV1',
  status: 'acknowledged',
  created_at: '2026-01-01T00:00:00Z',
  acknowledged_at: '2026-01-01T00:07:00Z',
  acknowledged_by: 'bob',
  resolved_at: null,
  responder: 'ann',
  owner_name: 'Ada Lovelace',
  owner_email: 'ada@example.com',
  tags: [],
};
const tl = (id: number, kind: TimelineEntry['kind'], created_at: string, author: string | null, body: string): TimelineEntry => ({
  id,
  incident_id: 12,
  kind,
  body,
  author,
  created_at,
});
const timeline = [
  tl(3, 'note', '2026-01-01T00:09:00Z', 'ann', 'Rolling back'),
  tl(1, 'status_change', '2026-01-01T00:00:00Z', null, 'triggered'),
  tl(2, 'escalation', '2026-01-01T00:05:00Z', 'system', 'escalated to Ada'),
];
const esc = (id: number, created_at: string, from: string, to: string, email: string): Escalation => ({
  id,
  incident_id: 12,
  from_name: from,
  to_name: to,
  to_email: email,
  created_at,
});
const escalations = [
  esc(2, '2026-01-01T00:06:00Z', 'Ada', 'Cy', 'cy@example.com'),
  esc(1, '2026-01-01T00:05:00Z', 'Bob', 'Ada', 'ada@example.com'),
];

function setup(o: { inc?: Incident; tl?: TimelineEntry[]; esc?: Escalation[]; notFound?: boolean } = {}) {
  const urls: string[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    urls.push(u.pathname);
    if (o.notFound) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    if (u.pathname === '/services') {
      return new Response(JSON.stringify([{ id: 1, name: 'Billing', owner_team: 't', priority: 1, escalation_timeout_minutes: 5 }]));
    }
    if (u.pathname.endsWith('/timeline')) return new Response(JSON.stringify(o.tl ?? timeline));
    if (u.pathname.endsWith('/escalations')) return new Response(JSON.stringify(o.esc ?? escalations));
    return new Response(JSON.stringify(o.inc ?? incident));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', 'show', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, urls, out: () => outs.join(''), err: () => errs.join('') };
}

describe('incidents show', () => {
  it('renders header, timeline and escalations oldest first', async () => {
    const t = setup();
    expect(await t.run(['12'])).toBe(0);
    expect(t.out()).toBe(
      `#12 Payments failing
Severity      SEV1
Status        acknowledged
Service       Billing
Responder      ann
Owner         Ada Lovelace <ada@example.com>
Created       2026-01-01 00:00:00Z
Acknowledged  2026-01-01 00:07:00Z
Acknowledged by bob
Resolved      -

Timeline
  2026-01-01 00:00:00Z  status_change  -  triggered
  2026-01-01 00:05:00Z  escalation  system  escalated to Ada
  2026-01-01 00:09:00Z  note  ann  Rolling back

Escalations
  2026-01-01 00:05:00Z  Bob -> Ada <ada@example.com>
  2026-01-01 00:06:00Z  Ada -> Cy <cy@example.com>
`,
    );
  });

  it('prints - for null fields and falls back to #id for an unknown service', async () => {
    const t = setup({
      inc: { ...incident, service_id: 9, responder: null, owner_name: null, owner_email: null, acknowledged_at: null, acknowledged_by: null },
    });
    await t.run(['12']);
    const out = t.out();
    expect(out).toContain('Service       #9\n');
    expect(out).toContain('Responder      -\n');
    expect(out).toContain('Owner         -\n');
    expect(out).toContain('Acknowledged  -\n');
    expect(out).toContain('Acknowledged by -\n');
  });

  it('prints (none) for empty sections', async () => {
    const t = setup({ tl: [], esc: [] });
    await t.run(['12']);
    expect(t.out()).toContain('\nTimeline\n  (none)\n\nEscalations\n  (none)\n');
  });

  it('--json prints the raw payload and skips /services', async () => {
    const t = setup();
    expect(await t.run(['12', '--json'])).toBe(0);
    expect(JSON.parse(t.out())).toEqual({ incident, timeline, escalations });
    expect(t.urls).not.toContain('/services');
  });

  it('maps 404 to "error: incident 99 not found" with exit 1', async () => {
    const t = setup({ notFound: true });
    expect(await t.run(['99'])).toBe(1);
    expect(t.err()).toBe('error: incident 99 not found\n');
  });

  it.each([[[]], [['abc']], [['0']], [['-1']], [['1.5']], [['1', '2']]])('rejects bad id %j with exit 2', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.err()).toContain('tidepool incidents show <id>');
    expect(t.urls).toEqual([]);
  });
});

describe('incidents show with --tz', () => {
  it('prints header, timeline and escalation times in the zone', async () => {
    const t = setup();
    expect(await t.run(['12', '--tz', 'Europe/Berlin'])).toBe(0);
    expect(t.out()).toContain('2026-01-01 01:00:00 CET  status_change');
    expect(t.out()).toContain('2026-01-01 01:06:00 CET  Ada -> Cy');
    expect(t.out()).not.toMatch(/\d\dZ/);
  });
  it('keeps --json in UTC', async () => {
    const t = setup();
    await t.run(['12', '--json', '--tz', 'Europe/Berlin']);
    expect(t.out()).toContain('2026-01-01T00:00:00Z');
    expect(t.out()).not.toContain('CET');
  });
});
