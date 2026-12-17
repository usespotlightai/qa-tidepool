import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import { ApiError, UsageError } from '../src/errors.js';
import type { Command, Context } from '../src/commands.js';

function setup(run?: (ctx: Context) => Promise<number>) {
  const seen: Context[] = [];
  const fake: Command = {
    name: 'fake',
    summary: 'A fake command',
    usage: 'tidepool fake',
    run: async (ctx) => {
      seen.push(ctx);
      return run ? run(ctx) : 0;
    },
  };
  let out = '';
  let err = '';
  const call = (argv: string[], env: Record<string, string | undefined> = {}) =>
    main(argv, env, {
      commands: [fake],
      out: (s) => (out += s),
      err: (s) => (err += s),
    });
  return { call, seen, out: () => out, err: () => err };
}

describe('url resolution', () => {
  it('flag beats env', async () => {
    const t = setup();
    expect(await t.call(['fake', '--url', 'http://a'], { TIDEPOOL_URL: 'http://b' })).toBe(0);
    expect(t.seen[0]?.baseUrl).toBe('http://a');
  });

  it('accepts the flag before the command', async () => {
    const t = setup();
    await t.call(['--url', 'http://a', 'fake']);
    expect(t.seen[0]?.baseUrl).toBe('http://a');
  });

  it('falls back to env', async () => {
    const t = setup();
    await t.call(['fake'], { TIDEPOOL_URL: 'http://b' });
    expect(t.seen[0]?.baseUrl).toBe('http://b');
  });

  it('exits 2 when missing', async () => {
    const t = setup();
    expect(await t.call(['fake'])).toBe(2);
    expect(t.err()).toBe('error: no API URL; pass --url or set TIDEPOOL_URL\n');
    expect(t.seen).toHaveLength(0);
  });

  it('runs a command with needsApi: false without a URL, with an empty baseUrl and the registry', async () => {
    const seen: Context[] = [];
    const local: Command = { name: 'local', summary: 's', usage: 'u', needsApi: false, run: async (ctx) => (seen.push(ctx), 0) };
    let err = '';
    expect(await main(['local'], {}, { commands: [local], err: (s) => (err += s) })).toBe(0);
    expect(await main(['local', '--url', 'http://a'], {}, { commands: [local], err: (s) => (err += s) })).toBe(0);
    expect(err).toBe('');
    expect(seen.map((c) => c.baseUrl)).toEqual(['', '']);
    expect(seen[0]?.commands).toEqual([local]);
  });

  it('passes the registry to commands', async () => {
    const t = setup();
    await t.call(['fake', '--url', 'http://a']);
    expect(t.seen[0]?.commands.map((c) => c.name)).toEqual(['fake']);
  });

  it('trims trailing slashes', async () => {
    const t = setup();
    await t.call(['fake', '--url', 'http://a///']);
    expect(t.seen[0]?.baseUrl).toBe('http://a');
  });
});

describe('help and version', () => {
  it('prints usage with commands for --help, -h and no args, without a URL', async () => {
    for (const argv of [['--help'], ['-h'], []]) {
      const t = setup();
      expect(await t.call(argv)).toBe(0);
      expect(t.out()).toContain('Usage: tidepool');
      expect(t.out()).toContain('fake');
      expect(t.out()).toContain('A fake command');
    }
  });

  it('prints the version without a URL', async () => {
    const t = setup();
    expect(await t.call(['--version'])).toBe(0);
    expect(t.out()).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});

describe('dispatch and exit codes', () => {
  it('unknown command exits 2 with help', async () => {
    const t = setup();
    expect(await t.call(['nope'], { TIDEPOOL_URL: 'http://a' })).toBe(2);
    expect(t.err()).toContain('error: unknown command "nope"');
    expect(t.err()).toContain('Usage: tidepool');
  });

  it('passes through the command exit code and args', async () => {
    const t = setup(async () => 1);
    expect(await t.call(['fake', 'x', 'y'], { TIDEPOOL_URL: 'http://a' })).toBe(1);
    expect(t.seen[0]?.args).toEqual(['x', 'y']);
  });
});

describe('error handling', () => {
  it('maps ApiError to exit 1 with an HTTP suffix', async () => {
    const t = setup(async () => {
      throw new ApiError(404, 'not found');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe('error: not found (HTTP 404)\n');
  });

  it('omits the suffix for network failures', async () => {
    const t = setup(async () => {
      throw new ApiError(0, 'cannot reach http://a: boom');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe('error: cannot reach http://a: boom\n');
  });

  it('maps UsageError to exit 2', async () => {
    const t = setup(async () => {
      throw new UsageError('bad ref');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(2);
    expect(t.err()).toBe('error: bad ref\n');
  });

  it('maps unknown errors to exit 1', async () => {
    const t = setup(async () => {
      throw new Error('oops');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe('error: oops\n');
  });
});

describe('time zone resolution', () => {
  const url = { TIDEPOOL_URL: 'http://a' };
  it('defaults to UTC', async () => {
    const t = setup();
    await t.call(['fake'], url);
    expect(t.seen[0]?.tz).toBe('UTC');
  });
  it('env alone works', async () => {
    const t = setup();
    await t.call(['fake'], { ...url, TIDEPOOL_TZ: 'Europe/Berlin' });
    expect(t.seen[0]?.tz).toBe('Europe/Berlin');
  });
  it('flag beats env', async () => {
    const t = setup();
    await t.call(['fake', '--tz', 'Asia/Tokyo'], { ...url, TIDEPOOL_TZ: 'Europe/Berlin' });
    expect(t.seen[0]?.tz).toBe('Asia/Tokyo');
  });
  it('treats empty or blank env as unset', async () => {
    for (const v of ['', '  ']) {
      const t = setup();
      expect(await t.call(['fake'], { ...url, TIDEPOOL_TZ: v })).toBe(0);
      expect(t.seen[0]?.tz).toBe('UTC');
    }
  });
  it('canonicalises case-insensitive names', async () => {
    const t = setup();
    await t.call(['fake', '--tz', 'europe/berlin'], url);
    expect(t.seen[0]?.tz).toBe('Europe/Berlin');
  });
  it('exits 2 naming a bad --tz, even without a URL', async () => {
    const t = setup();
    expect(await t.call(['fake', '--tz', 'Mars/Olympus'])).toBe(2);
    expect(t.err()).toBe('error: invalid time zone "Mars/Olympus"; use an IANA zone such as Europe/Berlin or UTC\n');
    expect(t.seen).toHaveLength(0);
  });
  it('exits 2 naming a bad TIDEPOOL_TZ', async () => {
    const t = setup();
    expect(await t.call(['fake'], { ...url, TIDEPOOL_TZ: 'Nope' })).toBe(2);
    expect(t.err()).toContain('"Nope"');
    expect(t.seen).toHaveLength(0);
  });
  it('treats an empty --tz as a usage error', async () => {
    const t = setup();
    expect(await t.call(['fake', '--tz', ''], url)).toBe(2);
    expect(t.err()).toContain('invalid time zone ""');
  });
  it('--help lists --tz and works with a bad zone', async () => {
    const t = setup();
    expect(await t.call(['--help'], { TIDEPOOL_TZ: 'Nope' })).toBe(0);
    expect(t.out()).toContain('--tz <zone>');
  });
});

describe('timeout', () => {
  type Fetch = typeof fetch;
  const hang: Fetch = (_i, init) =>
    new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason));
    });

  function timeoutSetup(fakeFetch: Fetch, run?: (ctx: Context) => Promise<number>) {
    const signals: (AbortSignal | undefined)[] = [];
    let err = '';
    const cmd: Command = {
      name: 'fake',
      summary: 's',
      usage: 'u',
      run: run ?? (async (ctx) => {
        await ctx.fetch('http://x/y');
        return 0;
      }),
    };
    const call = (argv: string[], env: Record<string, string | undefined> = {}) =>
      main(argv, env, {
        commands: [cmd],
        out: () => {},
        err: (s) => (err += s),
        fetch: (i, init) => {
          signals.push(init?.signal ?? undefined);
          return fakeFetch(i, init);
        },
      });
    return { call, signals, err: () => err };
  }

  const ok: Fetch = async () => new Response('{}');

  it('exits 1 with a clear message when a request hangs', async () => {
    const t = timeoutSetup(hang);
    expect(await t.call(['fake', '--url', 'http://a', '--timeout', '20ms'])).toBe(1);
    expect(t.err()).toBe('error: request to http://a timed out after 20ms (raise it with --timeout or TIDEPOOL_TIMEOUT)\n');
  });

  it('defaults to 30s and applies a signal', async () => {
    const t = timeoutSetup(ok);
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(0);
    expect(t.signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('reads TIDEPOOL_TIMEOUT, and the flag beats it', async () => {
    const t = timeoutSetup(hang);
    expect(await t.call(['fake', '--url', 'http://a', '--timeout', '20ms'], { TIDEPOOL_TIMEOUT: '10' })).toBe(1);
    expect(t.err()).toContain('timed out after 20ms');
    const e = timeoutSetup(hang);
    expect(await e.call(['fake', '--url', 'http://a'], { TIDEPOOL_TIMEOUT: '0.02' })).toBe(1);
    expect(e.err()).toContain('timed out after 20ms');
  });

  it('0 disables the timeout', async () => {
    const t = timeoutSetup(ok);
    await t.call(['fake', '--url', 'http://a', '--timeout', '0']);
    expect(t.signals[0]).toBeUndefined();
  });

  it('keeps a caller-supplied signal working', async () => {
    const caller = new AbortController();
    const t = timeoutSetup(hang, async (ctx) => {
      const p = ctx.fetch('http://x', { signal: caller.signal });
      caller.abort(new Error('mine'));
      await p;
      return 0;
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe('error: mine\n');
  });

  it.each(['abc', '-1', '', '1h'])('rejects %j with exit 2, even without a URL', async (bad) => {
    const t = timeoutSetup(ok);
    expect(await t.call(['fake', '--timeout', bad])).toBe(2);
    expect(t.err()).toBe(`error: invalid timeout "${bad}"; use e.g. 30s, 500ms, 2m or 0 to disable\n`);
  });

  it('is listed in --help', async () => {
    const t = setup();
    await t.call(['--help']);
    expect(t.out()).toContain('--timeout <dur>');
  });
});
