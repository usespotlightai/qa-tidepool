import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import { createClient } from '../src/client.js';

type Call = { method: string; path: string; body: unknown };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

const exportFile = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    exported_at: '2026-01-01T00:00:00Z',
    incident: { id: 3, service_id: 7, title: 'db down', severity: 'SEV1', responder: 'ann@x.io', status: 'resolved' },
    timeline: [
      { id: 3, kind: 'note', body: 'second', author: null, created_at: '2026-01-01T10:05:00Z' },
      { id: 2, kind: 'status_change', body: 'resolved', author: null, created_at: '2026-01-01T10:04:00Z' },
      { id: 1, kind: 'note', body: 'first', author: 'bob', created_at: '2026-01-01T10:01:00Z' },
    ],
    postmortem: null,
    action_items: [],
    extra: true,
    ...over,
  });

function setup(opts: { file?: string; replies?: Reply[]; stdin?: string; readError?: boolean } = {}) {
  const calls: Call[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const sleeps: number[] = [];
  const replies = [...(opts.replies ?? [])];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? 'GET', path, body });
    const r = replies.shift() ?? { status: path === '/incidents' ? 201 : 201, body: path === '/incidents' ? { id: 42 } : { id: 1 } };
    return new Response(JSON.stringify(r.body ?? { id: 1 }), { status: r.status, headers: r.headers });
  }) as typeof fetch;
  const stdin = Object.assign(
    (async function* () {
      if (opts.stdin !== undefined) yield Buffer.from(opts.stdin);
    })(),
    { isTTY: false },
  );
  const run = (args: string[]) =>
    main(['import', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => 0,
      stdin,
      readFile: async () => {
        if (opts.readError) throw new Error('ENOENT');
        return opts.file ?? exportFile();
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
  return { run, calls, sleeps, out: () => outs.join(''), err: () => errs.join('') };
}

describe('tidepool import', () => {
  it('creates the incident and replays notes oldest first', async () => {
    const t = setup();
    expect(await t.run(['f.json'])).toBe(0);
    expect(t.calls).toEqual([
      { method: 'POST', path: '/incidents', body: { service_id: 7, title: 'db down', severity: 'SEV1', responder: 'ann@x.io', force_severity: true } },
      { method: 'POST', path: '/incidents/42/timeline', body: { body: 'first', author: 'bob' } },
      { method: 'POST', path: '/incidents/42/timeline', body: { body: 'second' } },
    ]);
    expect(t.out()).toBe('created incident 42\n');
  });

  it('accepts the deprecated incident.assignee with a warning, and rejects a mismatch', async () => {
    const t = setup({ stdin: exportFile({ incident: { service_id: 7, title: 't', severity: 'SEV1', assignee: 'ann' } }) });
    expect(await t.run(['-'])).toBe(0);
    expect(t.calls[0]?.body).toMatchObject({ responder: 'ann' });
    expect(t.err()).toContain('deprecated');
    const bad = setup({
      stdin: exportFile({ incident: { service_id: 7, title: 't', severity: 'SEV1', assignee: 'ann', responder: 'bob' } }),
    });
    expect(await bad.run(['-'])).not.toBe(0);
    expect(bad.err()).toContain('must match');
  });

  it('reads stdin for -', async () => {
    const t = setup({ stdin: exportFile() });
    expect(await t.run(['-'])).toBe(0);
    expect(t.out()).toBe('created incident 42\n');
  });

  it.each([
    ['bad json', 'nope', 'not valid JSON'],
    ['version 2', exportFile({ version: 2 }), 'version'],
    ['no service', exportFile({ incident: { title: 't', severity: 'SEV1' } }), 'service_id'],
    ['zero service', exportFile({ incident: { service_id: 0, title: 't', severity: 'SEV1' } }), 'service_id'],
    ['empty title', exportFile({ incident: { service_id: 1, title: ' ', severity: 'SEV1' } }), 'title'],
    ['bad severity', exportFile({ incident: { service_id: 1, title: 't', severity: 'SEV9' } }), 'severity'],
  ])('rejects %s with exit 2 and no API call', async (_n, file, msg) => {
    const t = setup({ file });
    expect(await t.run(['f.json'])).toBe(2);
    expect(t.err()).toContain(msg);
    expect(t.calls).toEqual([]);
  });

  it('exits 2 when the file cannot be read, and without an argument', async () => {
    const t = setup({ readError: true });
    expect(await t.run(['missing.json'])).toBe(2);
    expect(await t.run([])).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it('reports a 404 on create as-is and sends no notes', async () => {
    const t = setup({ replies: [{ status: 404, body: { error: 'service not found' } }] });
    expect(await t.run(['f.json'])).toBe(1);
    expect(t.err()).toContain('service not found');
    expect(t.calls).toHaveLength(1);
  });

  it('reports the failing note and the incident id', async () => {
    const t = setup({ replies: [{ status: 201, body: { id: 42 } }, { status: 201 }, { status: 500, body: { error: 'boom' } }] });
    expect(await t.run(['f.json'])).toBe(1);
    expect(t.err()).toContain('note 2 of 2 failed: boom');
    expect(t.err()).toContain('incident 42');
    expect(t.out()).toBe('');
  });

  it('retries 429 on a note using Retry-After', async () => {
    const t = setup({
      replies: [{ status: 201, body: { id: 42 } }, { status: 429, headers: { 'retry-after': '2' } }, { status: 201 }, { status: 429, headers: { 'retry-after': '999' } }, { status: 429 }, { status: 201 }],
    });
    expect(await t.run(['f.json'])).toBe(0);
    expect(t.sleeps).toEqual([2000, 60000, 1000]);
  });

  it('gives up after 4 attempts on one note', async () => {
    const r429 = { status: 429, body: { error: 'slow down' }, headers: { 'retry-after': '1' } };
    const t = setup({ replies: [{ status: 201, body: { id: 42 } }, r429, r429, r429, r429] });
    expect(await t.run(['f.json'])).toBe(1);
    expect(t.calls).toHaveLength(5);
    expect(t.sleeps).toEqual([1000, 1000, 1000]);
    expect(t.err()).toContain('note 1 of 2 failed');
    expect(t.err()).toContain('incident 42');
  });
});

describe('client 429', () => {
  it('is not retried without retry429', async () => {
    let n = 0;
    const f = (async () => {
      n++;
      return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
    }) as typeof fetch;
    await expect(createClient({ baseUrl: 'http://api', fetch: f }).addNote(1, { body: 'x' })).rejects.toMatchObject({ status: 429 });
    expect(n).toBe(1);
  });
});
