import { describe, expect, it } from 'vitest';
import { exportCommand } from '../src/commands/export.js';
import { main } from '../src/main.js';

const CSV = '﻿id,title,note\r\n1,"Pay, ""down""","line1\nline2"\r\n2,\'=cmd,ünï\r\n';

function setup(reply: () => Response | Promise<Response> = () => new Response(CSV)) {
  const urls: string[] = [];
  const outs: string[] = [];
  let err = '';
  const f = (async (url: string) => {
    urls.push(url.replace('http://api', ''));
    return reply();
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    const code = await main([...argv, '--url', 'http://api'], {}, {
      commands: [exportCommand],
      fetch: f,
      out: (s) => outs.push(s),
      err: (s) => (err += s),
    });
    return { code, out: outs.join(''), outs, err };
  };
  return { run, urls };
}

describe('tidepool export incidents', () => {
  it('writes the body to stdout exactly, once, and nothing to stderr', async () => {
    const { run } = setup();
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31');
    expect(r.code).toBe(0);
    expect(r.outs).toEqual([CSV]);
    expect(r.err).toBe('');
  });

  it('handles a header-only result', async () => {
    const { run } = setup(() => new Response('id,title\r\n'));
    expect((await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-01')).out).toBe('id,title\r\n');
  });

  it('sends date-only bounds as whole UTC days', async () => {
    const { run, urls } = setup();
    await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31');
    expect(urls).toEqual([
      '/reports/incidents.csv?from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-31T23%3A59%3A59.999Z',
    ]);
  });

  it('normalises ISO offsets and sends team and service', async () => {
    const { run, urls } = setup();
    await run('export', 'incidents', '--from', '2026-01-01T02:00:00+02:00', '--to', '2026-01-02T00:00:00Z', '--team', 'Pay & Co', '--service', '3');
    const q = new URL(`http://x${urls[0]}`).searchParams;
    expect(urls[0]).toContain('team=Pay+%26+Co');
    expect(q.get('from')).toBe('2026-01-01T00:00:00.000Z');
    expect(q.get('to')).toBe('2026-01-02T00:00:00.000Z');
    expect(q.get('team')).toBe('Pay & Co');
    expect(q.get('service_id')).toBe('3');
  });

  it('sends each --severity as a repeated param, deduped', async () => {
    const { run, urls } = setup();
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31', '--severity', 'SEV1', '--severity', 'SEV2', '--severity', 'SEV1');
    expect(r.code).toBe(0);
    expect(urls[0]).toContain('severity=SEV1&severity=SEV2');
    expect(new URL(`http://x${urls[0]}`).searchParams.getAll('severity')).toEqual(['SEV1', 'SEV2']);
  });

  it('sends each --status as a repeated param, deduped, with --severity', async () => {
    const { run, urls } = setup();
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31', '--status', 'resolved', '--status', 'triggered', '--status', 'resolved', '--severity', 'SEV1');
    expect(r.code).toBe(0);
    const q = new URL(`http://x${urls[0]}`).searchParams;
    expect(q.getAll('status')).toEqual(['resolved', 'triggered']);
    expect(q.getAll('severity')).toEqual(['SEV1']);
  });

  it('rejects an unknown or wrong-case --status without calling the API', async () => {
    const { run, urls } = setup();
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31', '--status', 'Resolved');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--status');
    expect(r.err).toContain('triggered, acknowledged, resolved');
    expect(urls).toEqual([]);
  });

  it('rejects an unknown --severity without calling the API', async () => {
    const { run, urls } = setup();
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31', '--severity', 'sev1');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--severity');
    expect(urls).toEqual([]);
  });

  it.each([
    [['--to', '2026-01-02'], '--from'],
    [['--from', '2026-01-02'], '--to'],
    [['--from', '2026-13-01', '--to', '2026-01-02'], '--from'],
    [['--from', '2026-01-01', '--to', '2026-02-30'], '--to'],
    [['--from', '2026-01-01T00:00:00', '--to', '2026-01-02'], '--from'],
    [['--from', '2026-01-03', '--to', '2026-01-02'], '--from'],
    [['--from', '2026-01-01', '--to', '2026-01-02', '--service', 'abc'], '--service'],
    [['--from', '2026-01-01', '--to', '2026-01-02', '--service', '0'], '--service'],
    [['--from', '2026-01-01', '--to', '2026-01-02', '--team', ' '], '--team'],
    [['--from', '2026-01-01', '--to', '2026-01-02', 'extra'], 'extra'],
  ])('rejects %j with exit 2', async (flags, named) => {
    const { run, urls } = setup();
    const r = await run('export', 'incidents', ...flags);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain(named);
    expect(urls).toEqual([]);
  });

  it('accepts from equal to to', async () => {
    const { run } = setup();
    expect((await run('export', 'incidents', '--from', '2026-01-01T00:00:00Z', '--to', '2026-01-01T00:00:00Z')).code).toBe(0);
  });

  it('lists incidents for an unknown subcommand', async () => {
    const r = await setup().run('export', 'nope');
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('unknown subcommand "nope"');
    expect(r.err).toContain('incidents');
  });

  it('exits 1 with the API message on stderr for a 400', async () => {
    const { run } = setup(() => new Response('{"error":"range too long"}', { status: 400 }));
    const r = await run('export', 'incidents', '--from', '2020-01-01', '--to', '2026-01-01');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('range too long');
  });

  it('exits 1 for a non-JSON 500', async () => {
    const { run } = setup(() => new Response('oops', { status: 500 }));
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-02');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('500');
  });

  it('exits 1 when the API is unreachable', async () => {
    const { run } = setup(() => {
      throw new Error('ECONNREFUSED');
    });
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-02');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('cannot reach');
  });
});
