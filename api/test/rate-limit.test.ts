import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nonNegativeInt, positiveInt, positiveNumber } from '../src/rate-limit.js';

function setup(max = 3, windowMs = 60000) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const app = createApp(openDb(':memory:'), { now: () => new Date(t), rateLimit: { max, windowMs } });
  return { app, advance: (ms: number) => (t += ms) };
}
const get = (app: ReturnType<typeof setup>['app'], path: string, xff?: string) =>
  app.request(path, { headers: xff ? { 'x-forwarded-for': xff } : {} });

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

  it('keeps separate buckets per IP and keys on the last entry', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services', '1.1.1.1')).status).toBe(200);
    expect((await get(app, '/services', '2.2.2.2')).status).toBe(200);
    expect((await get(app, '/services', 'spoof-a, 3.3.3.3')).status).toBe(200);
    expect((await get(app, '/services', 'spoof-b, 3.3.3.3')).status).toBe(429);
  });

  it('shares an unknown bucket when the header is missing', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(app, '/services')).status).toBe(200);
    expect((await get(app, '/services')).status).toBe(429);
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

  it('never limits /health and /healthz', async () => {
    const { app } = setup(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/services', '1.1.1.1');
    for (let i = 0; i < 5; i++) {
      expect((await get(app, '/health', '1.1.1.1')).status).toBe(200);
      expect((await get(app, '/healthz', '1.1.1.1')).status).toBe(200);
    }
  });

  it('logs a rate_limited line', async () => {
    const { app } = setup(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await get(app, '/services', '1.1.1.1');
    await get(app, '/services', '1.1.1.1');
    expect(JSON.parse(warn.mock.calls[0]![0] as string)).toEqual({
      event: 'rate_limited', ip: '1.1.1.1', path: '/services', limit: 1,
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
