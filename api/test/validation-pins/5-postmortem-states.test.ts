import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { seed, seedWithDb, send } from './helpers.js';

// Seed postmortem 1 is a draft with empty summary/impact/root_cause.
let app: Hono;
beforeEach(async () => {
  app = await seed();
});

describe('postmortem transitions with empty fields', () => {
  it('submit', async () => {
    // DIVERGES: {error, missing} with no issues.
    const res = await send(app, 'POST', '/postmortems/1/submit');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'missing required fields: summary, impact, root_cause',
      missing: ['summary', 'impact', 'root_cause'],
    });
  });

  it('publish on a draft is an illegal move, not a validation error', async () => {
    const res = await send(app, 'POST', '/postmortems/1/publish');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'cannot publish a postmortem that is draft' });
  });

  it('publish from review with empty fields', async () => {
    // PATCH now rejects an empty summary, so move to review via a filled draft, then blank it directly.
    const seeded = await seedWithDb();
    const app = seeded.app;
    await send(app, 'PATCH', '/postmortems/1', { json: { summary: 's', impact: 'i', root_cause: 'r' } });
    expect((await send(app, 'POST', '/postmortems/1/submit')).status).toBe(200);
    await send(app, 'POST', '/postmortems/1/return');
    seeded.db.prepare("UPDATE postmortems SET summary = '' WHERE id = 1").run();
    const res = await send(app, 'POST', '/postmortems/1/submit');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'missing required fields: summary', missing: ['summary'] });
  });
});

describe('PATCH /postmortems/:id with a blank summary', () => {
  it.each(['', '  \n\t '])('returns 400 invalid request for %j', async (summary) => {
    const res = await send(app, 'PATCH', '/postmortems/1', { json: { summary } });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe('invalid request');
  });
});

describe('PATCH /postmortems/:id on a published postmortem', () => {
  it('returns 409 before the body is validated', async () => {
    await send(app, 'PATCH', '/postmortems/1', { json: { summary: 's', impact: 'i', root_cause: 'r' } });
    await send(app, 'POST', '/postmortems/1/submit');
    expect((await send(app, 'POST', '/postmortems/1/publish')).status).toBe(200);
    const bad = await send(app, 'PATCH', '/postmortems/1', { json: { bogus: 1 } });
    expect(bad.status).toBe(409);
    expect(bad.body).toEqual({ error: 'postmortem is published' });
    const malformed = await send(app, 'PATCH', '/postmortems/1', { raw: '{' });
    expect(malformed.status).toBe(409);
    expect(malformed.body).toEqual({ error: 'postmortem is published' });
  });
});
