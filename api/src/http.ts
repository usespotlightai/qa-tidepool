import type { MiddlewareHandler } from 'hono';

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const noStore: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
};

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const noSniff: MiddlewareHandler = async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  await next();
};

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const corpSameOrigin: MiddlewareHandler = async (c, next) => {
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  await next();
};

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const referrerPolicy: MiddlewareHandler = async (c, next) => {
  c.header('Referrer-Policy', 'no-referrer');
  await next();
};

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const frameDeny: MiddlewareHandler = async (c, next) => {
  c.header('X-Frame-Options', 'DENY');
  await next();
};

const REQUEST_ID = /^[\x20-\x7e]{1,128}$/;

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const echoRequestId: MiddlewareHandler = async (c, next) => {
  const id = c.req.header('x-request-id');
  if (id !== undefined && REQUEST_ID.test(id)) c.header('X-Request-Id', id);
  await next();
};

// Set before `next()` so it is on the context for every response, including 304s and errors.
export const varyAcceptEncoding: MiddlewareHandler = async (c, next) => {
  c.header('Vary', 'Accept-Encoding');
  await next();
};

// Set before `next()` so it is on the context for validator 400s and `app.onError` responses too.
export const frameDeny: MiddlewareHandler = async (c, next) => {
  c.header('X-Frame-Options', 'DENY');
  await next();
};
