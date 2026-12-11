import { describe, expect, it, vi, type Mock } from 'vitest';
import { Hono, type Context, type Next } from 'hono';
import { echoRequestId } from '../src/http.js';

const makeApp = () => {
  const app = new Hono();
  app.get('/', echoRequestId, (c) => c.text('ok'));
  return app;
};

const request = (app: Hono, id?: string) => {
  if (id !== undefined) {
    return app.request('/', { headers: { 'x-request-id': id } });
  }
  return app.request('/', {});
};

describe('echoRequestId', () => {
  describe('accepted: echoed verbatim', () => {
    it('echoes a typical id', async () => {
      const res = await request(makeApp(), 'req-abc_123');
      expect(res.headers.get('x-request-id')).toBe('req-abc_123');
    });

    it('echoes an id with spaces', async () => {
      const res = await request(makeApp(), 'req-abc 123');
      expect(res.headers.get('x-request-id')).toBe('req-abc 123');
    });

    it('echoes 1 character (lower bound)', async () => {
      const res = await request(makeApp(), 'a');
      expect(res.headers.get('x-request-id')).toBe('a');
    });

    it('echoes exactly 128 characters (upper bound)', async () => {
      const id = 'a'.repeat(128);
      const res = await request(makeApp(), id);
      expect(res.headers.get('x-request-id')).toBe(id);
    });

    it('echoes the full printable ASCII range from space to tilde', async () => {
      // Note: Headers API trims leading/trailing whitespace, so we test a range that starts with !
      // The regex allows space (0x20), so we test that separately in another test
      const id = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join('');
      const res = await request(makeApp(), id);
      expect(res.headers.get('x-request-id')).toBe(id);
    });
  });

  describe('rejected: no header set', () => {
    it('sends no header when the request has none', async () => {
      const res = await request(makeApp());
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo 129 characters', async () => {
      const res = await request(makeApp(), 'a'.repeat(129));
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo 1000 characters', async () => {
      const res = await request(makeApp(), 'a'.repeat(1000));
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo empty string', async () => {
      const res = await request(makeApp(), '');
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo non-printable byte 0x7f', async () => {
      const res = await request(makeApp(), 'ab\x7fcd');
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo non-ASCII (Latin-1 é)', async () => {
      const res = await request(makeApp(), 'café');
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo tab in the middle', async () => {
      const res = await request(makeApp(), 'ab\tcd');
      expect(res.headers.has('x-request-id')).toBe(false);
    });

    it('does not echo control characters via stub context', async () => {
      for (const char of ['\n', '\r', '\0']) {
        const headerSpy = vi.fn();
        const stubContext = {
          req: {
            header: () => char,
          },
          header: headerSpy,
        } as unknown as Context;

        // Call the middleware directly with the stub context
        const next = vi.fn().mockResolvedValue(undefined);
        await echoRequestId(stubContext, next as Next);

        // Verify next was called but header was not set
        expect(next).toHaveBeenCalled();
        expect((headerSpy as Mock).mock.calls).toEqual([]);
      }
    });
  });

  describe('behavior: always calls next(), sets header before next()', () => {
    it('always calls next() even with a rejected id', async () => {
      const app = new Hono();
      const nextSpy = vi.fn();
      app.use(async (c, next) => {
        return echoRequestId(c, async () => {
          nextSpy();
          return next();
        });
      });
      app.get('/', (c) => c.text('ok'));

      const res = await request(app, 'a'.repeat(129)); // rejected id
      expect(nextSpy).toHaveBeenCalled();
      expect(res.status).toBe(200);
    });

    it('sets header before next() so handler errors carry it', async () => {
      const app = new Hono();
      app.use(echoRequestId);
      app.get('/error', () => {
        throw new Error('handler error');
      });
      app.onError((err, c) => {
        return c.text('error', 500);
      });

      const res = await app.request('/error', {
        headers: { 'x-request-id': 'valid-id' },
      });
      expect(res.status).toBe(500);
      expect(res.headers.get('x-request-id')).toBe('valid-id');
    });

    it('returns 200 for a rejected id from handler (not short-circuited)', async () => {
      const res = await request(makeApp(), 'a'.repeat(200));
      expect(res.status).toBe(200);
      expect(res.headers.has('x-request-id')).toBe(false);
    });
  });
});
