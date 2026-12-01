import { describe, expect, it } from 'vitest';
import { exportCommand } from '../src/commands/export.js';
import { main } from '../src/main.js';

const DOC = { version: 1, exported_at: '2026-01-01T00:00:00.000Z', incident: { id: 7 }, timeline: [], postmortem: null, action_items: [] };
const MD = '# Incident 7\n\nbody without trailing newline';

function setup(reply: () => Response | Promise<Response> = () => Response.json(DOC), writeError?: Error) {
  const urls: string[] = [];
  const outs: string[] = [];
  const writes: [string, string][] = [];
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
      writeFile: async (p, d) => {
        if (writeError) throw writeError;
        writes.push([p, d]);
      },
    });
    return { code, outs, err };
  };
  return { run, urls, writes };
}

const PRETTY = `${JSON.stringify(DOC, null, 2)}\n`;

describe('tidepool export <id>', () => {
  it('prints pretty JSON once by default', async () => {
    const { run, urls, writes } = setup();
    const r = await run('export', '7');
    expect(r.code).toBe(0);
    expect(r.outs).toEqual([PRETTY]);
    expect(r.err).toBe('');
    expect(urls).toEqual(['/incidents/7/export?format=json']);
    expect(writes).toEqual([]);
  });

  it('prints Markdown verbatim, once', async () => {
    const { run, urls } = setup(() => new Response(MD));
    const r = await run('export', '7', '--format', 'md');
    expect(r.outs).toEqual([MD]);
    expect(urls).toEqual(['/incidents/7/export?format=md']);
  });

  it('accepts explicit --format json', async () => {
    expect((await setup().run('export', '7', '--format', 'json')).outs).toEqual([PRETTY]);
  });

  it.each([[['--format', 'xml']], [['--format']], [['--format', 'MD']], [['--out', '']], [['--output', '']], [['--out', 'a', '--output', 'b']], [['--from', '2026-01-01']]])(
    'usage error for %j without a request',
    async (extra) => {
      const { run, urls } = setup();
      const r = await run('export', '7', ...extra);
      expect(r.code).toBe(2);
      expect(urls).toEqual([]);
    },
  );

  it('writes json to --out and prints nothing', async () => {
    const { run, writes } = setup();
    const r = await run('export', '7', '--out', 'f.json');
    expect(r.code).toBe(0);
    expect(r.outs).toEqual([]);
    expect(writes).toEqual([['f.json', PRETTY]]);
  });

  it('writes json to --output like --out', async () => {
    const { run, writes } = setup();
    const r = await run('export', '7', '--output', 'f.json');
    expect(r.code).toBe(0);
    expect(r.outs).toEqual([]);
    expect(writes).toEqual([['f.json', PRETTY]]);
  });

  it('writes md to --out and prints nothing', async () => {
    const { run, writes } = setup(() => new Response(MD));
    const r = await run('export', '7', '--format', 'md', '--out', 'f.md');
    expect(r.outs).toEqual([]);
    expect(writes).toEqual([['f.md', MD]]);
  });

  it('exits 1 with error when the write fails', async () => {
    const { run } = setup(undefined, new Error('EACCES: denied'));
    const r = await run('export', '7', '--out', '/x/f');
    expect(r.code).toBe(1);
    expect(r.err).toBe('error: EACCES: denied\n');
    expect(r.outs).toEqual([]);
  });

  it('exits 1 with the API message on 404 and does not write', async () => {
    const { run, writes } = setup(() => Response.json({ error: 'incident 9 not found' }, { status: 404 }));
    const r = await run('export', '9', '--out', 'f.json');
    expect(r.code).toBe(1);
    expect(r.err).toContain('incident 9 not found');
    expect(writes).toEqual([]);
  });

  it('exits 1 when the API is unreachable', async () => {
    const { run } = setup(() => {
      throw new Error('boom');
    });
    expect((await run('export', '7')).code).toBe(1);
  });

  it.each([['abc'], ['0'], ['1.5']])('id %s is an unknown subcommand', async (id) => {
    const { run, urls } = setup();
    const r = await run('export', id);
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown subcommand');
    expect(urls).toEqual([]);
  });

  it('rejects an extra positional', async () => {
    expect((await setup().run('export', '1', '2')).code).toBe(2);
  });

  it('still exports incidents as CSV and prints usage when bare', async () => {
    const { run, urls } = setup(() => new Response('id\r\n'));
    const r = await run('export', 'incidents', '--from', '2026-01-01', '--to', '2026-01-31');
    expect(r.code).toBe(0);
    expect(r.outs).toEqual(['id\r\n']);
    expect(urls[0]).toContain('/reports/incidents.csv');
    const bare = await run('export');
    expect(bare.code).toBe(0);
    expect(bare.outs.at(-1)).toContain('tidepool export <id>');
  });
});

describe('client.exportIncident', () => {
  it('parses json and keeps md text', async () => {
    const { createClient } = await import('../src/client.js');
    const mk = (res: () => Response) => createClient({ baseUrl: 'http://api', fetch: (async () => res()) as unknown as typeof fetch });
    expect((await mk(() => Response.json(DOC)).exportIncident(7, 'json')).version).toBe(1);
    expect(await mk(() => new Response(MD)).exportIncident(7, 'md')).toBe(MD);
  });
});
