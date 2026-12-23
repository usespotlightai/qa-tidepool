import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';
import type { Db } from './db.js';
import { DEFAULT_BURN_THRESHOLD } from './budget-alerts.js';
import type { Resolver } from './webhook-url-guard.js';
import type { RouteDeps } from './routes/deps.js';
import { routeModules } from './routes/index.js';
import { createSecretBox, SecretKeyMissingError } from './webhook-secrets.js';
import { rateLimit, type TrustedProxies } from './rate-limit.js';
import { noStore } from './http.js';
import { version } from './version.js';

export function createApp(
  db: Db,
  opts: { now?: () => Date; rateLimit?: { max: number; windowMs: number; trustedProxies?: TrustedProxies }; sloBurnThreshold?: number; webhookFetch?: typeof fetch; webhookResolve?: Resolver; webhookTimeoutMs?: number; secretKey?: Buffer; previousSecretKey?: Buffer; reportError?: (err: unknown, route: string) => void } = {},
): Hono {
  const app = new Hono();
  const now = opts.now ?? (() => new Date());
  const secrets = createSecretBox(opts.secretKey ?? null, opts.previousSecretKey ?? null);
  if (opts.rateLimit) app.use('*', rateLimit({ ...opts.rateLimit, now }));
  app.get('/health', noStore, (c) => c.json({ ok: true, status: 'ok', version }));
  const deps: RouteDeps = {
    db,
    now,
    secrets,
    webhookFetch: opts.webhookFetch ?? fetch,
    webhookResolve: opts.webhookResolve,
    webhookTimeoutMs: opts.webhookTimeoutMs,
    sloBurnThreshold: opts.sloBurnThreshold ?? DEFAULT_BURN_THRESHOLD,
  };
  for (const register of routeModules) register(app, deps);
  app.notFound((c) => c.json({ error: 'not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof SecretKeyMissingError) return c.json({ error: err.message }, 503);
    const path = (routePath(c) && routePath(c) !== '*') ? routePath(c) : '-';
    console.error(`unhandled_error method=${c.req.method} path=${path}`, err);
    opts.reportError?.(err, `${c.req.method} ${path}`);
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}
