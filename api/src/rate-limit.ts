import { BlockList, isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';

export type RateLimitOptions = {
  max: number;
  windowMs: number;
  now: () => Date;
  exempt?: string[];
  trustedProxies?: TrustedProxies;
};

type Entry = { count: number; resetAt: number };

const SWEEP_EVERY = 1000;

export type TrustedProxies = { count: number; has: (ip: string) => boolean };

const NO_PROXIES: TrustedProxies = { count: 0, has: () => false };

/** Strips brackets, a port, and the IPv4-mapped prefix; lowercases. Returns '' if not an IP. */
function normalizeIp(raw: string): string {
  let v = raw.trim().toLowerCase();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracket) v = bracket[1]!;
  else if (/^[^:]+:\d+$/.test(v)) v = v.slice(0, v.indexOf(':'));
  if (v.startsWith('::ffff:') && isIP(v.slice(7)) === 4) v = v.slice(7);
  return isIP(v) === 0 ? '' : v;
}

const family = (ip: string) => (isIP(ip) === 4 ? 'ipv4' : 'ipv6');

/** Parses a comma-separated list of IPs/CIDRs. Throws on a bad entry; empty trusts nobody. */
export function parseTrustedProxies(value: string | undefined): TrustedProxies {
  const list = new BlockList();
  let count = 0;
  for (const entry of (value ?? '').split(',').map((e) => e.trim()).filter((e) => e !== '')) {
    const [addr = '', prefix, ...rest] = entry.split('/');
    const a = addr.trim().toLowerCase();
    const ip = isIP(a) === 0 ? '' : normalizeIp(a);
    const bits = prefix === undefined ? undefined : Number(prefix);
    const max = ip === '' ? 0 : family(ip) === 'ipv4' ? 32 : 128;
    if (
      ip === '' ||
      rest.length > 0 ||
      (prefix !== undefined && (!/^\d+$/.test(prefix) || bits! > max))
    ) {
      throw new Error(`invalid TRUSTED_PROXIES entry: "${entry}"`);
    }
    if (bits === undefined) list.addAddress(ip, family(ip));
    else list.addSubnet(ip, bits, family(ip));
    count++;
  }
  if (count === 0) return NO_PROXIES;
  return { count, has: (ip) => list.check(ip, family(ip)) };
}

function peerAddress(c: Context): string {
  try {
    return normalizeIp(getConnInfo(c).remote.address ?? '');
  } catch {
    return '';
  }
}

/**
 * Keys on the direct peer. X-Forwarded-For is read only when the peer is a trusted proxy;
 * then the right-most entry that is not itself a trusted proxy is used.
 */
export function clientIp(c: Context, trusted: TrustedProxies = NO_PROXIES): string {
  const peer = peerAddress(c);
  if (peer === '') return 'unknown';
  if (!trusted.has(peer)) return peer;
  const header = c.req.header('x-forwarded-for') ?? '';
  const parts = header.split(',').map((p) => p.trim()).filter((p) => p !== '');
  for (let i = parts.length - 1; i >= 0; i--) {
    const ip = normalizeIp(parts[i]!);
    if (ip === '') return peer;
    if (!trusted.has(ip)) return ip;
  }
  return peer;
}

export function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && Number.isInteger(n) && n > 0 ? n : fallback;
}

export function positiveNumber(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

export function nonNegativeInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function rateLimit(opts: RateLimitOptions): MiddlewareHandler {
  const exempt = new Set(opts.exempt ?? ['/health', '/healthz', '/healthz/ping']);
  const entries = new Map<string, Entry>();
  let hits = 0;

  return async (c, next) => {
    if (exempt.has(c.req.path)) return next();
    const nowMs = opts.now().getTime();

    if (++hits % SWEEP_EVERY === 0) {
      for (const [key, e] of entries) if (e.resetAt <= nowMs) entries.delete(key);
    }

    const ip = clientIp(c, opts.trustedProxies);
    let entry = entries.get(ip);
    if (!entry || entry.resetAt <= nowMs) {
      entry = { count: 0, resetAt: nowMs + opts.windowMs };
      entries.set(ip, entry);
    }
    entry.count++;

    const resetIn = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
    const setHeaders = () => {
      c.header('RateLimit-Limit', String(opts.max));
      c.header('RateLimit-Remaining', String(Math.max(0, opts.max - entry.count)));
      c.header('RateLimit-Reset', String(resetIn));
    };

    if (entry.count > opts.max) {
      console.warn(
        JSON.stringify({
          event: 'rate_limited', ip, path: c.req.path, method: c.req.method, limit: opts.max,
        }),
      );
      c.header('Retry-After', String(resetIn));
      setHeaders();
      return c.json({ error: 'rate limit exceeded' }, 429);
    }
    await next();
    setHeaders();
  };
}
