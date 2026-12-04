import type { MiddlewareHandler } from 'hono';

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const noStore: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
};
