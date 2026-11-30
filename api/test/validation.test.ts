import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { invalidRequest, parseId, parseJson, validateJson, validateQuery } from '../src/validation.js';

const schema = z.object({ name: z.string().min(1) });

const makeApp = () => {
  const app = new Hono();
  app.post('/json', validateJson(schema), (c) => c.json({ got: c.get('body') }));
  app.post('/nullable', validateJson(z.object({ n: z.string() }).nullable()), (c) => c.json({ got: c.get('body') }));
  app.post('/manual', async (c) => {
    const r = await parseJson(c, schema);
    return r.ok ? c.json(r.data) : r.response;
  });
  app.get('/q', validateQuery(z.object({ limit: z.coerce.number().int().min(1) })), (c) =>
    c.json({ limit: c.req.valid('query').limit }),
  );
  app.get('/custom', (c) => invalidRequest(c, [{ code: 'custom', path: ['x'], message: 'bad' }]));
  return app;
};

const post = (app: Hono, path: string, raw: string) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });

const INVALID_UNDEFINED = {
  error: 'invalid request',
  issues: [
    {
      code: 'invalid_type',
      expected: 'object',
      path: [],
      message: 'Invalid input: expected object, received undefined',
    },
  ],
};

afterEach(() => vi.restoreAllMocks());

describe('validateJson', () => {
  it('passes a valid body to the handler', async () => {
    const res = await post(makeApp(), '/json', '{"name":"a"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ got: { name: 'a' } });
  });

  it('answers an empty body with the invalid-request shape', async () => {
    const res = await post(makeApp(), '/json', '');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(INVALID_UNDEFINED);
  });

  it('answers malformed JSON with the invalid-request shape', async () => {
    const res = await post(makeApp(), '/json', '{');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(INVALID_UNDEFINED);
  });

  it('lists schema issues', async () => {
    const res = await post(makeApp(), '/json', '{"name":""}');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['name']);
  });

  it('accepts a JSON null for a nullable schema but rejects an empty body', async () => {
    const app = makeApp();
    const ok = await post(app, '/nullable', 'null');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ got: null });
    expect((await post(app, '/nullable', '')).status).toBe(400);
  });
});

describe('parseJson', () => {
  it('returns the same 400 body', async () => {
    const res = await post(makeApp(), '/manual', '{');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(INVALID_UNDEFINED);
  });
});

describe('validateQuery', () => {
  it('coerces a valid query', async () => {
    const res = await makeApp().request('/q?limit=5');
    expect(await res.json()).toEqual({ limit: 5 });
  });

  it('rejects an invalid query with the shared shape', async () => {
    const res = await makeApp().request('/q?limit=0');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues).toHaveLength(1);
  });
});

describe('parseId', () => {
  it.each([
    ['1', 1],
    ['42', 42],
    ['0', undefined],
    ['-1', undefined],
    ['abc', undefined],
    ['1.5', undefined],
    ['', undefined],
  ])('parseId(%j) = %s', (raw, expected) => {
    expect(parseId(raw)).toBe(expected);
  });

  it('is undefined for a missing param', () => {
    expect(parseId(undefined)).toBeUndefined();
  });
});

describe('invalidRequest', () => {
  it('builds the body and logs without the request body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const res = await makeApp().request('/custom');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid request',
      issues: [{ code: 'custom', path: ['x'], message: 'bad' }],
    });
    expect(info).toHaveBeenCalledWith('validation.rejected method=GET path=/custom issues=1');
  });
});
