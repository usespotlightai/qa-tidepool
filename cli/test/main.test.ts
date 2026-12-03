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
