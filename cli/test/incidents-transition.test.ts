import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Incident } from '../src/types.js';

const inc = (o: Partial<Incident> = {}): Incident => ({
  id: 12,
  service_id: 1,
  title: 'Payments failing',
  severity: 'SEV1',
  status: 'acknowledged',
  created_at: '2026-01-01T00:00:00Z',
  acknowledged_at: null,
  resolved_at: null,
  responder: null,
  owner_name: null,
  owner_email: null,
  tags: [],
  ...o,
});

type Reply = { status: number; body: unknown } | 'throw';

function setup(reply: Reply) {
  const calls: { method: string | undefined; path: string; body: unknown }[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method, path: new URL(String(input)).pathname, body: init?.body });
    if (reply === 'throw') throw new Error('ECONNREFUSED');
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['incidents', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
    });
  return { run, calls, out: () => outs.join(''), err: () => errs.join('') };
}

const cases = [
  {
    name: 'ack',
    path: 'acknowledge',
    past: 'acknowledged',
    status: 'acknowledged' as const,
    refusals: ['incident already acknowledged', 'incident already resolved'],
  },
  {
    name: 'resolve',
    path: 'resolve',
    past: 'resolved',
    status: 'resolved' as const,
    refusals: [
      'cannot resolve a triggered SEV2 incident (only SEV4 may skip acknowledge)',
      'incident already resolved',
    ],
  },
  {
    name: 'reopen',
    path: 'reopen',
    past: 'reopened',
    status: 'triggered' as const,
    refusals: ['incident is not resolved'],
  },
];

describe.each(cases)('incidents $name', (c) => {
  it('sends a body-less POST to the right path and prints a confirmation', async () => {
    const t = setup({ status: 200, body: inc({ status: c.status }) });
    expect(await t.run([c.name, '12'])).toBe(0);
    expect(t.calls).toEqual([{ method: 'POST', path: `/incidents/12/${c.path}`, body: undefined }]);
    expect(t.out()).toBe(`#12 ${c.past} — Payments failing\n`);
    expect(t.err()).toBe('');
  });

  it('--json prints the returned incident', async () => {
    const incident = inc({ status: c.status });
    const t = setup({ status: 200, body: incident });
    expect(await t.run([c.name, '12', '--json'])).toBe(0);
    expect(JSON.parse(t.out())).toEqual(incident);
  });

  it.each(c.refusals)('passes the 409 refusal through: %s', async (reason) => {
    const t = setup({ status: 409, body: { error: reason } });
    expect(await t.run([c.name, '12'])).toBe(1);
    expect(t.err()).toBe(`error: ${reason}\n`);
    expect(t.out()).toBe('');
  });

  it('reports a 404', async () => {
    const t = setup({ status: 404, body: { error: 'not found' } });
    expect(await t.run([c.name, '99'])).toBe(1);
    expect(t.err()).toBe('error: incident 99 not found\n');
  });

  it.each([[[]], [['abc']], [['0']], [['-3']], [['1.5']], [['1', '2']]])('bad id %j is a usage error', async (args) => {
    const t = setup({ status: 200, body: inc() });
    expect(await t.run([c.name, ...args])).toBe(2);
    expect(t.calls).toEqual([]);
    const acceptsNote = c.name === 'ack' || c.name === 'reopen';
    expect(t.err()).toBe(`error: usage: tidepool incidents ${c.name} <id> ${acceptsNote ? '[--note <text>] ' : ''}[--json]\n`);
  });

  it('reports a network failure with exit 1', async () => {
    const t = setup('throw');
    expect(await t.run([c.name, '12'])).toBe(1);
    expect(t.err()).toContain('cannot reach http://api');
  });
});

describe('incidents ack --note', () => {
  it('sends the trimmed note as a JSON body', async () => {
    const t = setup({ status: 200, body: inc() });
    expect(await t.run(['ack', '12', '--note', '  on it ', ])).toBe(0);
    expect(t.calls).toEqual([{ method: 'POST', path: '/incidents/12/acknowledge', body: JSON.stringify({ note: 'on it' }) }]);
  });

  it('a blank note is a usage error with no request', async () => {
    const t = setup({ status: 200, body: inc() });
    expect(await t.run(['ack', '12', '--note', '   '])).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it('resolve rejects --note', async () => {
    const t = setup({ status: 200, body: inc() });
    expect(await t.run(['resolve', '12', '--note', 'x'])).toBe(2);
    expect(t.calls).toEqual([]);
  });
});

describe('incidents reopen --note', () => {
  it('sends the trimmed note as a JSON body', async () => {
    const t = setup({ status: 200, body: inc({ status: 'triggered' }) });
    expect(await t.run(['reopen', '12', '--note', '  investigating ', ])).toBe(0);
    expect(t.calls).toEqual([{ method: 'POST', path: '/incidents/12/reopen', body: JSON.stringify({ note: 'investigating' }) }]);
  });

  it('a blank note is a usage error with no request', async () => {
    const t = setup({ status: 200, body: inc() });
    expect(await t.run(['reopen', '12', '--note', '   '])).toBe(2);
    expect(t.calls).toEqual([]);
  });
});

describe('incidents help', () => {
  it('lists ack, resolve and reopen', async () => {
    const t = setup({ status: 200, body: {} });
    await t.run([]);
    expect(t.out()).toContain('ack');
    expect(t.out()).toContain('tidepool incidents resolve <id>');
    expect(t.out()).toContain('reopen');
  });
});
