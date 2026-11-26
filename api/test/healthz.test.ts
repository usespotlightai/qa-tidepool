import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('GET /healthz', () => {
  it('returns ok when the database answers', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok' });
  });

  it('returns 503 with db down when the query throws', async () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    db.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app.request('/healthz');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', db: 'down' });
  });
});
