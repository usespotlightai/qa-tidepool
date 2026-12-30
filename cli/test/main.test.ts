import { describe, expect, it, vi } from 'vitest';
import { main } from '../src/main.js';
import { ApiError, TimeoutError, UsageError } from '../src/errors.js';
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
    expect(t.err()).toBe(
      'error: cannot reach http://a: boom\n' +
        'hint: check TIDEPOOL_URL / --url, and that the API answers: curl http://a/healthz\n',
    );
  });

  it('hints at --timeout for a request timeout, not at the URL', async () => {
    const t = setup(async () => {
      throw new TimeoutError('request to http://a timed out after 30s (raise it with --timeout or TIDEPOOL_TIMEOUT)');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe(
      'error: request to http://a timed out after 30s (raise it with --timeout or TIDEPOOL_TIMEOUT)\n' +
        'hint: the API is slow or down; retry, or raise --timeout (now 30s); see RUNBOOK "tidepool CLI hangs or fails"\n',
    );
    expect(t.err()).not.toContain('TIDEPOOL_URL');
  });

  it('shows the --timeout value in the timeout hint', async () => {
    const t = setup(async () => {
      throw new TimeoutError('request to http://a timed out after 50ms (raise it with --timeout or TIDEPOOL_TIMEOUT)');
    });
    await t.call(['fake', '--url', 'http://a', '--timeout', '50ms']);
    expect(t.err()).toContain('raise --timeout (now 50ms);');
  });

  it('hints about rate limiting on a 429', async () => {
    const t = setup(async () => {
      throw new ApiError(429, 'Too many requests');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe(
      'error: Too many requests (HTTP 429)\n' +
        'hint: rate limited (100 req/min per IP); wait the Retry-After time and retry\n',
    );
  });

  it.each([500, 503])('hints at the health check on a %i', async (status) => {
    const t = setup(async () => {
      throw new ApiError(status, 'boom');
    });
    expect(await t.call(['fake', '--url', 'http://a'])).toBe(1);
    expect(t.err()).toBe(
      `error: boom (HTTP ${status})\n` +
        'hint: the API failed; check its health with curl http://a/healthz and retry; see RUNBOOK\n',
    );
  });

  it.each([400, 404, 409])('prints no hint on a %i', async (status) => {
    const t = setup(async () => {
      throw new ApiError(status, 'nope');
    });
    await t.call(['fake', '--url', 'http://a']);
    expect(t.err()).toBe(`error: nope (HTTP ${status})\n`);
  });

  it('prints no hint for usage errors or unknown errors', async () => {
    const u = setup(async () => {
      throw new UsageError('bad ref');
    });
    await u.call(['fake', '--url', 'http://a']);
    expect(u.err()).not.toContain('hint:');
    const o = setup(async () => {
      throw new Error('invalid JSON in response');
    });
    await o.call(['fake', '--url', 'http://a']);
    expect(o.err()).not.toContain('hint:');
  });

  it('hints on a 429 that survives the retries (end to end)', async () => {
    let err = '';
    const code = await main(['incidents', 'list', '--url', 'http://a'], {}, {
      out: () => {},
      err: (s) => (err += s),
      sleep: async () => {},
      fetch: async () => new Response('{}', { status: 429, headers: { 'retry-after': '1' } }),
    });
    expect(code).toBe(1);
    expect(err).toContain('hint: rate limited (100 req/min per IP); wait the Retry-After time and retry\n');
  });

  it('hints on an unreachable API (end to end)', async () => {
    let err = '';
    const code = await main(['incidents', 'list', '--url', 'http://a/'], {}, {
      out: () => {},
      err: (s) => (err += s),
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(code).toBe(1);
    expect(err).toContain('hint: check TIDEPOOL_URL / --url, and that the API answers: curl http://a/healthz\n');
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
    expect(t.err()).toBe(
      'error: request to http://a timed out after 20ms (raise it with --timeout or TIDEPOOL_TIMEOUT)\n' +
        'hint: the API is slow or down; retry, or raise --timeout (now 20ms); see RUNBOOK "tidepool CLI hangs or fails"\n',
    );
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
    await t.call(['fake', '--url', 'http://a', '--timeout', '0', '--deadline', '0']);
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

describe('deadline', () => {
  type Fetch = typeof fetch;
  const hang: Fetch = (_i, init) =>
    new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason));
    });
  const MSG = (d: string) => `error: command exceeded the overall deadline of ${d} (raise it with --deadline or TIDEPOOL_DEADLINE)\n` +
    `hint: the command took too long overall; raise --deadline (now ${d}) or set TIDEPOOL_DEADLINE, 0 disables it; see RUNBOOK "tidepool CLI hangs or fails"\n`;

  async function run(argv: string[], fakeFetch: Fetch, env: Record<string, string | undefined> = {}, cmd?: Command) {
    let err = '';
    let out = '';
    const started = Date.now();
    const code = await main(argv, env, {
      ...(cmd ? { commands: [cmd] } : {}),
      out: (s) => (out += s),
      err: (s) => (err += s),
      fetch: fakeFetch,
    });
    return { code, err, out, ms: Date.now() - started };
  }

  const fetchCmd: Command = {
    name: 'fake',
    summary: 's',
    usage: 'u',
    run: async (ctx) => {
      await ctx.fetch('http://x/y');
      return 0;
    },
  };

  it('ends a paged list that stalls on page 2', async () => {
    let calls = 0;
    const f: Fetch = (i, init) => {
      calls++;
      if (calls === 1) {
        return Promise.resolve(new Response(JSON.stringify({ items: [], next_cursor: 'c1' }), { headers: { 'content-type': 'application/json' } }));
      }
      return hang(i, init);
    };
    const r = await run(['incidents', 'list', '--url', 'http://a'], f, { TIDEPOOL_DEADLINE: '50ms' });
    expect(r.code).toBe(1);
    expect(r.err).toBe(MSG('50ms'));
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(r.ms).toBeLessThan(1000);
  });

  it('ends a 429 loop at the deadline instead of sleeping', async () => {
    const f: Fetch = async () => new Response('{}', { status: 429, headers: { 'retry-after': '60' } });
    const r = await run(['incidents', 'list', '--url', 'http://a'], f, { TIDEPOOL_DEADLINE: '50ms' });
    expect(r.code).toBe(1);
    expect(r.err).toBe(MSG('50ms'));
    expect(r.ms).toBeLessThan(1000);
  });

  it('defaults to 60s and prints it as 60s', async () => {
    vi.useFakeTimers();
    try {
      const p = run(['fake', '--url', 'http://a', '--timeout', '0'], hang, {}, fetchCmd);
      await vi.advanceTimersByTimeAsync(59_999);
      let settled = false;
      void p.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const r = await p;
      expect(r.code).toBe(1);
      expect(r.err).toBe(MSG('60s'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the 429 sleep timer when the deadline aborts it', async () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    try {
      const f: Fetch = async () => new Response('{}', { status: 429, headers: { 'retry-after': '60' } });
      const before = clear.mock.calls.length;
      const r = await run(['incidents', 'list', '--url', 'http://a'], f, { TIDEPOOL_DEADLINE: '50ms' });
      expect(r.err).toBe(MSG('50ms'));
      expect(clear.mock.calls.length).toBeGreaterThan(before);
    } finally {
      clear.mockRestore();
    }
  });

  it('ends a stalled request with --timeout 0', async () => {
    const r = await run(['fake', '--url', 'http://a', '--timeout', '0', '--deadline', '50ms'], hang, {}, fetchCmd);
    expect(r.code).toBe(1);
    expect(r.err).toBe(MSG('50ms'));
  });

  it('wins over a longer --timeout', async () => {
    const r = await run(['fake', '--url', 'http://a', '--timeout', '10s', '--deadline', '50ms'], hang, {}, fetchCmd);
    expect(r.err).toBe(MSG('50ms'));
  });

  it('flag beats env; empty env is unset', async () => {
    const a = await run(['fake', '--url', 'http://a', '--timeout', '0', '--deadline', '30ms'], hang, { TIDEPOOL_DEADLINE: '10s' }, fetchCmd);
    expect(a.err).toBe(MSG('30ms'));
    const b = await run(['fake', '--url', 'http://a', '--timeout', '0'], hang, { TIDEPOOL_DEADLINE: '0.03' }, fetchCmd);
    expect(b.err).toBe(MSG('30ms'));
    const c = await run(['fake', '--url', 'http://a'], async () => new Response('{}'), { TIDEPOOL_DEADLINE: '' }, fetchCmd);
    expect(c.code).toBe(0);
  });

  it('0 disables the deadline', async () => {
    const slow: Fetch = () => new Promise((res) => setTimeout(() => res(new Response('{}')), 80));
    const r = await run(['fake', '--url', 'http://a', '--deadline', '0'], slow, {}, fetchCmd);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
  });

  it.each(['abc', '-1', '', '1h'])('rejects %j with exit 2', async (bad) => {
    const r = await run(['fake', '--deadline', bad], async () => new Response('{}'), {}, fetchCmd);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`error: invalid deadline "${bad}"; use e.g. 30s, 500ms, 2m or 0 to disable\n`);
  });

  it("drops a command's own output after the deadline fires", async () => {
    const cmd: Command = {
      name: 'fake',
      summary: 's',
      usage: 'u',
      run: async (ctx) => {
        try {
          await ctx.fetch('http://x/y');
        } catch {
          ctx.err('note 2 of 3 failed\n');
          return 1;
        }
        return 0;
      },
    };
    const r = await run(['fake', '--url', 'http://a', '--deadline', '30ms'], hang, {}, cmd);
    expect(r.code).toBe(1);
    expect(r.err).toBe(MSG('30ms'));
  });

  it('is listed in --help', async () => {
    const r = await run(['--help'], hang);
    expect(r.out).toContain('--deadline <dur>');
  });

  it('is accepted by commands that parse options strictly', async () => {
    const r = await run(['completion', 'bash', '--deadline', '5s'], hang);
    expect(r.code).toBe(0);
  });
});
