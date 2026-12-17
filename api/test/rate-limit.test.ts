import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nonNegativeInt, parseTrustedProxies, positiveInt, positiveNumber } from '../src/rate-limit.js';

const PEER = '9.9.9.9';

function setup(max = 3, windowMs = 60000, trusted?: string) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const app = createApp(openDb(':memory:'), {
    now: () => new Date(t),
    rateLimit: { max, windowMs, trustedProxies: parseTrustedProxies(trusted) },
  });
  return { app, advance: (ms: number) => (t += ms) };
}
const get = (app: ReturnType<typeof setup>['app'], path: string, xff?: string, peer: string | null = PEER) =>
  app.request(
    path,
    { headers: xff ? { 'x-forwarded-for': xff } : {} },
    peer === null ? undefined : { incoming: { socket: { remoteAddress: peer } } },
  );

afterEach(() => vi.restoreAllMocks());

describe('rate limiting', () => {
  it('returns 429 with Retry-After after max requests', async () => {
    const { app } = setup();
    for (let i = 0; i < 3; i++) expect((await get(app, '/services', '1.1.1.1')).status).toBe(200);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await get(app, '/services', '1.1.1.1');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(await res.json()).toEqual({ error: 'rate limit exceeded' });
  });

  it('sends RateLimit headers on every response, including 429 and 404', async () => {
    const { app, advance } = setup();
    const seen = async (path = '/services') => {
      const r = await get(app, path, '1.1.1.1');
      return [r.status, r.headers.get('ratelimit-limit'), r.headers.get('ratelimit-remaining'), r.headers.get('ratelimit-reset')];
    };
    expect(await seen()).toEqual([200, '3', '2', '60']);
    advance(20000);
    expect(await seen()).toEqual([200, '3', '1', '40']);
    expect(await seen('/nope')).toEqual([404, '3', '0', '40']);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await seen()).toEqual([429, '3', '0', '40']);
    advance(40000);
    expect(await seen()).toEqual([200, '3', '2', '60']);
    const other = await get(app, '/services', '2.2.2.2', '8.8.8.8');
    expect(other.headers.get('ratelimit-remaining')).toBe('2');
  });

  it('sends no RateLimit headers on exempt paths', async () => {
    const { app } = setup();
    for (const p of ['/health', '/healthz', '/healthz/ping']) {
      const r = await get(app, p, '1.1.1.1');
      expect(r.headers.get('ratelimit-limit')).toBeNull();
      expect(r.headers.get('ratelimit-remaining')).toBeNull();
      expect(r.headers.get('ratelimit-reset')).toBeNull();
    }
  });

  it('ignores X-Forwarded-For by default and keys on the peer', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', 'a')).status).toBe(200);
    expect((await get(app, '/services', '3.3.3.3')).status).toBe(429);
    expect((await get(app, '/services', '3.3.3.3', '8.8.8.8')).status).toBe(200);
  });

  it('ignores X-Forwarded-For from an untrusted peer even with a list', async () => {
    const { app } = setup(1, 60000, '10.0.0.0/8');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', '1.1.1.1')).status).toBe(200);
    expect((await get(app, '/services', '2.2.2.2')).status).toBe(429);
  });

  it('uses the right-most untrusted entry from a trusted peer', async () => {
    const { app } = setup(1, 60000, '9.9.9.9');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', '1.1.1.1')).status).toBe(200);
    expect((await get(app, '/services', '2.2.2.2')).status).toBe(200);
    expect((await get(app, '/services', 'spoof-a, 3.3.3.3')).status).toBe(200);
    expect((await get(app, '/services', 'spoof-b, 3.3.3.3')).status).toBe(429);
  });

  it('skips several trusted hops', async () => {
    const { app } = setup(1, 60000, '9.9.9.9, 10.0.0.0/8');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', 'x, 3.3.3.3, 10.1.1.1')).status).toBe(200);
    expect((await get(app, '/services', 'y, 3.3.3.3, 10.2.2.2')).status).toBe(429);
  });

  it('falls back to the peer when the header is missing, all trusted or malformed', async () => {
    const { app } = setup(1, 60000, '9.9.9.9');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services')).status).toBe(200);
    expect((await get(app, '/services', '9.9.9.9')).status).toBe(429);
    expect((await get(app, '/services', '1.1.1.1, not-an-ip')).status).toBe(429);
    expect(JSON.parse(warn.mock.calls[0]![0] as string).ip).toBe('9.9.9.9');
  });

  it('keys on unknown without a peer, even when a list is set', async () => {
    const { app } = setup(1, 60000, '0.0.0.0/0');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', '1.1.1.1', null)).status).toBe(200);
    expect((await get(app, '/services', '2.2.2.2', null)).status).toBe(429);
    expect(JSON.parse(warn.mock.calls[0]![0] as string).ip).toBe('unknown');
  });

  it('matches IPv4-mapped peers, IPv6 CIDRs and normalizes ports and brackets', async () => {
    const a = setup(1, 60000, '10.0.0.0/8');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(a.app, '/services', '1.1.1.1:5555', '::ffff:10.0.0.1')).status).toBe(200);
    expect((await get(a.app, '/services', '1.1.1.1', '::ffff:10.0.0.1')).status).toBe(429);
    const b = setup(1, 60000, 'fd00::/8');
    expect((await get(b.app, '/services', '[2001:db8::1]:443', 'fd00::5')).status).toBe(200);
    expect((await get(b.app, '/services', '2001:DB8::1', 'fd00::6')).status).toBe(429);
  });

  it('resets after the window and Retry-After shrinks', async () => {
    const { app, advance } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/services', '1.1.1.1');
    advance(20000);
    const res = await get(app, '/services', '1.1.1.1');
    expect(res.headers.get('retry-after')).toBe('40');
    advance(40000);
    expect((await get(app, '/services', '1.1.1.1')).status).toBe(200);
  });

  it('never limits /health, /healthz and /healthz/ping', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/services', '1.1.1.1');
    for (let i = 0; i < 5; i++) {
      expect((await get(app, '/health', '1.1.1.1')).status).toBe(200);
      expect((await get(app, '/healthz', '1.1.1.1')).status).toBe(200);
      expect((await get(app, '/healthz/ping', '1.1.1.1')).status).toBe(200);
    }
  });

  it('does not exempt other /healthz/ paths', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/healthz/other', '1.1.1.1');
    expect((await get(app, '/healthz/other', '1.1.1.1')).status).toBe(429);
  });

  it('logs a rate_limited line', async () => {
    const { app } = setup(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/services', '1.1.1.1');
    await get(app, '/services', '1.1.1.1');
    expect(JSON.parse(warn.mock.calls[0]![0] as string)).toEqual({
      event: 'rate_limited', ip: PEER, path: '/services', method: 'GET', limit: 1,
    });
  });

  it('logs the method of a rate-limited write', async () => {
    const { app } = setup(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const post = () =>
      app.request('/services', { method: 'POST' }, { incoming: { socket: { remoteAddress: PEER } } });
    await post();
    expect((await post()).status).toBe(429);
    expect(JSON.parse(warn.mock.calls[0]![0] as string)).toEqual({
      event: 'rate_limited', ip: PEER, path: '/services', method: 'POST', limit: 1,
    });
  });

  it('is not installed without config', async () => {
    const app = createApp(openDb(':memory:'));
    for (let i = 0; i < 150; i++) expect((await app.request('/services')).status).toBe(200);
  });
});

describe('positiveInt', () => {
  it('falls back on invalid values', () => {
    expect(positiveInt(undefined, 100)).toBe(100);
    expect(positiveInt('abc', 100)).toBe(100);
    expect(positiveInt('0', 100)).toBe(100);
    expect(positiveInt('-5', 100)).toBe(100);
    expect(positiveInt('25', 100)).toBe(25);
  });
});

describe('nonNegativeInt', () => {
  it('accepts 0 and positive integers, otherwise falls back', () => {
    expect(nonNegativeInt(undefined, 30)).toBe(30);
    expect(nonNegativeInt('0', 30)).toBe(0);
    expect(nonNegativeInt('5', 30)).toBe(5);
    expect(nonNegativeInt('-1', 30)).toBe(30);
    expect(nonNegativeInt('abc', 30)).toBe(30);
    expect(nonNegativeInt('1.5', 30)).toBe(30);
    expect(nonNegativeInt('', 30)).toBe(30);
  });
});

describe('positiveNumber', () => {
  it('accepts positive finite numbers, otherwise falls back', () => {
    expect(positiveNumber('7.5', 14.4)).toBe(7.5);
    expect(positiveNumber(undefined, 14.4)).toBe(14.4);
    for (const bad of ['abc', '', '  ', '0', '-2', 'NaN', 'Infinity']) {
      expect(positiveNumber(bad, 14.4)).toBe(14.4);
    }
  });
});

describe('parseTrustedProxies', () => {
  it('trusts nobody when empty', () => {
    for (const v of [undefined, '', '  ', ' , ']) {
      const t = parseTrustedProxies(v);
      expect(t.count).toBe(0);
      expect(t.has('10.0.0.1')).toBe(false);
    }
  });

  it('accepts IPs and CIDRs', () => {
    const t = parseTrustedProxies('10.0.0.1, 192.168.0.0/16,::1');
    expect(t.count).toBe(3);
    expect(t.has('10.0.0.1')).toBe(true);
    expect(t.has('192.168.5.5')).toBe(true);
    expect(t.has('::1')).toBe(true);
    expect(t.has('10.0.0.2')).toBe(false);
  });

  it('throws on a bad entry', () => {
    for (const bad of ['nope', '10.0.0.1/33', '10.0.0.1/x', '/', '10.0.0.0/8/1', '::1/129', '1.2.3.4:80']) {
      expect(() => parseTrustedProxies(bad)).toThrow(/TRUSTED_PROXIES/);
    }
  });
});
