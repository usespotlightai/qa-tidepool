import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { ActionItem, Postmortem } from '../src/types.js';

const draft: Postmortem = {
  id: 5,
  incident_id: 12,
  summary: '',
  impact: 'Checkout down 20m',
  root_cause: '',
  state: 'draft',
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  published_at: null,
  timeline: [{ at: '2026-01-01T00:05:00Z', kind: 'detected', text: 'Alert fired' }],
};
const published: Postmortem = { ...draft, state: 'published', summary: 'DB failover', published_at: '2026-01-03T10:00:00Z' };
const item = (id: number, title: string, status: ActionItem['status']): ActionItem => ({
  id,
  postmortem_id: 5,
  title,
  owner_email: 'ada@example.com',
  due_date: '2026-02-01',
  status,
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  completed_at: null,
});
const items = [item(1, 'Add alert', 'open'), item(2, 'Fix runbook', 'done')];

function setup(o: { pm?: Postmortem; items?: ActionItem[]; error?: string; status?: number } = {}) {
  const urls: string[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const methods: string[] = [];
  const bodies: unknown[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET');
    bodies.push(init?.body);
    const path = new URL(String(input)).pathname;
    urls.push(path);
    if (o.error !== undefined) return new Response(JSON.stringify({ error: o.error }), { status: o.status ?? 404 });
    if (path.endsWith('/action-items')) return new Response(JSON.stringify(o.items ?? items));
    return new Response(JSON.stringify(o.pm ?? draft));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['postmortem', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, urls, methods, bodies, out: () => outs.join(''), err: () => errs.join('') };
}

describe('postmortem', () => {
  it('renders a draft without a Published line', async () => {
    const t = setup();
    expect(await t.run(['12'])).toBe(0);
    expect(t.out()).toBe(
      `Postmortem #5 for incident #12
State       draft
Summary     -
Impact      Checkout down 20m
Root cause  -

Timeline
  2026-01-01 00:05:00Z  detected  Alert fired

Action items
  TITLE        OWNER            DUE         STATUS
  Add alert    ada@example.com  2026-02-01  open
  Fix runbook  ada@example.com  2026-02-01  done
`,
    );
  });

  it('shows the published date', async () => {
    const t = setup({ pm: published });
    await t.run(['12']);
    expect(t.out()).toContain('State       published\nPublished   2026-01-03 10:00:00Z\nSummary     DB failover\n');
  });

  it('prints (none) without timeline or action items', async () => {
    const t = setup({ pm: { ...draft, timeline: [] }, items: [] });
    await t.run(['12']);
    expect(t.out()).toContain('\nTimeline\n  (none)\n\nAction items\n  (none)\n');
  });

  it('--json prints postmortem and action items', async () => {
    const t = setup();
    expect(await t.run(['12', '--json'])).toBe(0);
    expect(JSON.parse(t.out())).toEqual({ postmortem: draft, action_items: items });
    expect(t.urls).toEqual(['/incidents/12/postmortem', '/postmortems/5/action-items']);
  });

  it('reports a missing postmortem with the API message', async () => {
    const t = setup({ error: 'postmortem for incident 12 not found' });
    expect(await t.run(['12'])).toBe(1);
    expect(t.err()).toBe('error: postmortem for incident 12 not found\n');
    expect(t.urls).toEqual(['/incidents/12/postmortem']);
  });

  it('reports an unknown incident', async () => {
    const t = setup({ error: 'incident 99 not found' });
    expect(await t.run(['99'])).toBe(1);
    expect(t.err()).toBe('error: incident 99 not found\n');
  });

  it.each([[[]], [['abc']], [['0']], [['-1']], [['1.5']], [['1', '2']]])('rejects bad id %j with exit 2', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.err()).toContain('tidepool postmortem <incident id>');
    expect(t.urls).toEqual([]);
  });

  describe('create', () => {
    it('prints a one-line summary and POSTs without a body', async () => {
      const t = setup();
      expect(await t.run(['create', '12'])).toBe(0);
      expect(t.out()).toBe('Created postmortem #5 for incident #12 (draft)\n');
      expect(t.urls).toEqual(['/incidents/12/postmortem']);
      expect(t.methods).toEqual(['POST']);
      expect(t.bodies[0]).toBeUndefined();
    });

    it('--json prints the bare postmortem, also before the id', async () => {
      const t = setup();
      expect(await t.run(['create', '--json', '12'])).toBe(0);
      expect(JSON.parse(t.out())).toEqual(draft);
    });

    it.each(['incident is not resolved', 'postmortem already exists', 'postmortems are only for SEV1 and SEV2 incidents'])(
      'exits 1 with the API message on 409 %s',
      async (message) => {
        const t = setup({ error: message, status: 409 });
        expect(await t.run(['create', '12'])).toBe(1);
        expect(t.err()).toBe(`error: ${message}\n`);
        expect(t.out()).toBe('');
      },
    );

    it('exits 1 with the API message on 404', async () => {
      const t = setup({ error: 'incident 99 not found' });
      expect(await t.run(['create', '99'])).toBe(1);
      expect(t.err()).toBe('error: incident 99 not found\n');
    });

    it.each([[[]], [['abc']], [['0']], [['-1']], [['1.5']], [['1', '2']]])('rejects bad id %j with exit 2', async (args) => {
      const t = setup();
      expect(await t.run(['create', ...args])).toBe(2);
      expect(t.err()).toContain('postmortem create <incident id>');
      expect(t.urls).toEqual([]);
    });
  });
});
