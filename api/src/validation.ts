import type { Context, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

type Hook = Parameters<typeof zValidator>[2];

const OFFSET_MESSAGE = 'offset must be between 0 and 10000';
/** Optional `?offset=` for list routes: an integer string 0..10000. */
export const offsetQuerySchema = z
  .string()
  .regex(/^\d+$/, OFFSET_MESSAGE)
  .transform(Number)
  .pipe(z.number().max(10000, OFFSET_MESSAGE));

export const idSchema = z.object({ id: z.coerce.number().int().positive() });

/** The one 400 body for a rejected request. Never logs the request body. */
export function invalidRequest(c: Context, issues: readonly object[]): Response {
  console.info(`validation.rejected method=${c.req.method} path=${c.req.routePath} issues=${issues.length}`);
  return c.json({ error: 'invalid request', issues }, 400);
}

/** 415 unless the Content-Type is application/json (parameters such as charset are ignored). Never logs the body. */
export function requireJson(c: Context): Response | undefined {
  const header = c.req.header('content-type');
  const type = header?.split(';')[0]?.trim().toLowerCase();
  if (type === 'application/json') return undefined;
  console.info(
    `validation.unsupported_media_type method=${c.req.method} path=${c.req.routePath} content_type=${header ?? ''}`,
  );
  return c.json({ error: 'unsupported media type', detail: 'Content-Type must be application/json' }, 415);
}

export const ACTOR_MAX = 100;

/** The acting user from `X-Tidepool-User`, trimmed (blank counts as absent); 400 when longer than ACTOR_MAX. */
export function actorHeader(
  c: Context,
): { ok: true; value: string | undefined } | { ok: false; response: Response } {
  const value = c.req.header('X-Tidepool-User')?.trim();
  if (value !== undefined && value.length > ACTOR_MAX) {
    return {
      ok: false,
      response: invalidRequest(c, [
        { code: 'too_big', path: ['X-Tidepool-User'], message: `must be at most ${ACTOR_MAX} characters` },
      ]),
    };
  }
  return { ok: true, value: value || undefined };
}

/** zValidator hook (query, and any validator that still uses zValidator). */
export const onInvalid: Hook = (result, c) => {
  if (!result.success) return invalidRequest(c, result.error.issues);
  return undefined;
};

export const validateQuery = <T extends z.ZodTypeAny>(schema: T) => zValidator('query', schema, onInvalid);

/** Empty or malformed JSON is treated as an undefined body, so it fails the schema like any other bad body. */
export async function parseJson<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  onFail?: (issues: z.ZodIssue[], c: Context) => void,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: Response }> {
  const raw: unknown = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    onFail?.(parsed.error.issues, c);
    return { ok: false, response: invalidRequest(c, parsed.error.issues) };
  }
  return { ok: true, data: parsed.data };
}

/** Middleware: validates the JSON body before the handler; read it with `c.get('body')`. */
export const validateJson = <T extends z.ZodTypeAny>(
  schema: T,
  onFail?: (issues: z.ZodIssue[], c: Context) => void,
): MiddlewareHandler<{ Variables: { body: z.infer<T> } }> =>
  createMiddleware<{ Variables: { body: z.infer<T> } }>(async (c, next) => {
    const result = await parseJson(c, schema, onFail);
    if (!result.ok) return result.response;
    c.set('body', result.data);
    await next();
    return undefined;
  });

/** Middleware: 400 naming the first query parameter that appears more than once, whether or not the route knows it. */
export const rejectRepeatedQuery = (event: string): MiddlewareHandler =>
  createMiddleware(async (c, next) => {
    const repeated = Object.entries(c.req.queries()).find(([, values]) => values.length > 1)?.[0];
    if (repeated === undefined) return next();
    console.info(`${event} reason=repeated_param param=${JSON.stringify(repeated)}`);
    return invalidRequest(c, [{ code: 'custom', path: [repeated], message: `${repeated} must not be repeated` }]);
  });

/** Parses a path id; the caller decides what a missing id means (404 in every route today). */
export function parseId(raw: string | undefined): number | undefined {
  const parsed = idSchema.safeParse({ id: raw });
  return parsed.success ? parsed.data.id : undefined;
}
