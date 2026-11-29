import type { Context, MiddlewareHandler } from 'hono';

export type RateLimitOptions = {
  max: number;
  windowMs: number;
  now: () => Date;
  exempt?: string[];
};

type Entry = { count: number; resetAt: number };

const SWEEP_EVERY = 1000;

/** The one trusted proxy appends the real client address, so trust the last entry. */
export function clientIp(c: Context): string {
  const header = c.req.header('x-forwarded-for');
  if (!header) return 'unknown';
  const parts = header.split(',').map((p) => p.trim()).filter((p) => p !== '');
  return parts[parts.length - 1] ?? 'unknown';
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
  const exempt = new Set(opts.exempt ?? ['/health', '/healthz']);
  const entries = new Map<string, Entry>();
  let hits = 0;

  return async (c, next) => {
    if (exempt.has(c.req.path)) return next();
    const nowMs = opts.now().getTime();

    if (++hits % SWEEP_EVERY === 0) {
      for (const [key, e] of entries) if (e.resetAt <= nowMs) entries.delete(key);
    }

    const ip = clientIp(c);
    let entry = entries.get(ip);
    if (!entry || entry.resetAt <= nowMs) {
      entry = { count: 0, resetAt: nowMs + opts.windowMs };
      entries.set(ip, entry);
    }
    entry.count++;

    if (entry.count > opts.max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
      console.warn(
        JSON.stringify({ event: 'rate_limited', ip, path: c.req.path, limit: opts.max }),
      );
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: 'rate limit exceeded' }, 429);
    }
    return next();
  };
}
