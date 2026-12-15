import { describe, expect, it } from 'vitest';
import { tagsCommand } from '../src/commands/tags.js';
import { main } from '../src/main.js';

function setup(opts: { list?: unknown[]; status?: number; network?: boolean } = {}) {
  const calls: { method: string; path: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (opts.network) throw new Error('down');
    calls.push({ method: init?.method ?? 'GET', path: url.replace('http://api', '') });
    if (opts.status) return new Response(JSON.stringify({ error: 'boom' }), { status: opts.status });
    return new Response(JSON.stringify(opts.list ?? []));
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main([...argv, '--url', 'http://api'], {}, { commands: [tagsCommand], fetch: f, out: (s) => (out += s), err: (s) => (err += s) });
    return { code, out, err };
  };
  return { run, calls };
}
const unsorted = [{ tag: 'db', count: 12 }, { tag: 'api', count: 3 }, { tag: 'cache', count: 1 }];

describe('tidepool tags', () => {
  it('prints a sorted table', async () => {
    const { run, calls } = setup({ list: unsorted });
    expect(await run('tags')).toEqual({ code: 0, out: 'TAG    COUNT\napi    3\ncache  1\ndb     12\n', err: '' });
    expect(calls).toEqual([{ method: 'GET', path: '/tags' }]);
  });
  it('--json prints a sorted array', async () => {
    const { run } = setup({ list: unsorted });
    const r = await run('tags', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual([{ tag: 'api', count: 3 }, { tag: 'cache', count: 1 }, { tag: 'db', count: 12 }]);
  });
  it('--json with no tags prints []', async () => {
    expect(await setup().run('tags', '--json')).toEqual({ code: 0, out: '[]\n', err: '' });
  });
  it('prints no tags when empty', async () => {
    expect(await setup().run('tags')).toEqual({ code: 0, out: 'no tags\n', err: '' });
  });
  it('sorts by code unit', async () => {
    const r = await setup({ list: [{ tag: 'a', count: 1 }, { tag: 'B', count: 2 }] }).run('tags', '--json');
    expect(JSON.parse(r.out).map((t: { tag: string }) => t.tag)).toEqual(['B', 'a']);
  });
  it('extra argument exits 2 with usage', async () => {
    const r = await setup().run('tags', 'extra');
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: tidepool tags [--json]');
  });
  it('API 500 exits 1', async () => {
    const r = await setup({ status: 500 }).run('tags');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
  });
  it('network failure exits 1', async () => {
    expect((await setup({ network: true }).run('tags')).code).toBe(1);
  });
});
