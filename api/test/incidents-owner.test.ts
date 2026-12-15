import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

let app: Hono;
let db: Db;
let id: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const setOwner = (body: unknown, target: string | number = id) =>
  send('PATCH', `/incidents/${target}/owner`, body);

const timelineCount = (): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM incident_timeline').get() as { n: number }).n;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const serviceId = ((await s.json()) as { id: number }).id;
  const i = await send('POST', '/incidents', {
    service_id: serviceId,
    title: 'x',
    severity: 'SEV2',
    responder: 'sam',
  });
  id = ((await i.json()) as IncidentRow).id;
});

describe('PATCH /incidents/:id/owner', () => {
  it('sets the owner and returns the full incident', async () => {
    const res = await setOwner({ name: 'Ada', email: 'ada@example.com' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as IncidentRow;
    expect(body).toMatchObject({ id, title: 'x', owner_name: 'Ada', owner_email: 'ada@example.com' });
  });

  it('replaces an existing owner', async () => {
    await setOwner({ name: 'Ada', email: 'ada@example.com' });
    const res = await setOwner({ name: 'Bo', email: 'bo@example.com' });
    expect(await res.json()).toMatchObject({ owner_name: 'Bo', owner_email: 'bo@example.com' });
  });

  it('clears the owner with null', async () => {
    await setOwner({ name: 'Ada', email: 'ada@example.com' });
    const res = await setOwner(null);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ owner_name: null, owner_email: null });
  });

  it('trims name and email and keeps email case', async () => {
    const res = await setOwner({ name: '  Ada  ', email: '  Ada@Example.com ' });
    expect(await res.json()).toMatchObject({ owner_name: 'Ada', owner_email: 'Ada@Example.com' });
  });

  it.each([
    ['missing name', { email: 'a@example.com' }],
    ['missing email', { name: 'Ada' }],
    ['empty name', { name: '', email: 'a@example.com' }],
    ['whitespace name', { name: '   ', email: 'a@example.com' }],
    ['bad email', { name: 'Ada', email: 'nope' }],
    ['extra key', { name: 'Ada', email: 'a@example.com', role: 'x' }],
    ['empty object', {}],
    ['string body', 'Ada'],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await setOwner(body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: unknown[] };
    expect(json.error).toBe('invalid request');
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it('accepts a 100-character name', async () => {
    const name100 = 'a'.repeat(100);
    const res = await setOwner({ name: name100, email: 'a@example.com' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ owner_name: name100 });
  });

  it('rejects a 101-character name with 400', async () => {
    const name101 = 'a'.repeat(101);
    const res = await setOwner({ name: name101, email: 'a@example.com' });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: unknown[] };
    expect(json.error).toBe('invalid request');
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it('accepts a 254-character email', async () => {
    const email254 = 'a'.repeat(64) + '@' + 'b'.repeat(63) + '.' + 'c'.repeat(63) + '.' + 'd'.repeat(57) + '.com';
    expect(email254.length).toBe(254);
    const res = await setOwner({ name: 'Ada', email: email254 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ owner_email: email254 });
  });

  it('rejects a 255-character email with 400', async () => {
    const email255 = 'a'.repeat(65) + '@' + 'b'.repeat(63) + '.' + 'c'.repeat(63) + '.' + 'd'.repeat(57) + '.com';
    expect(email255.length).toBe(255);
    const res = await setOwner({ name: 'Ada', email: email255 });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: unknown[] };
    expect(json.error).toBe('invalid request');
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it('trims and accepts a 100-character name with surrounding whitespace', async () => {
    const name100 = 'a'.repeat(100);
    const res = await setOwner({ name: '  ' + name100 + '  ', email: 'a@example.com' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ owner_name: name100 });
  });

  it('trims and accepts a 101-character name (1 space + 100 real chars)', async () => {
    const name100 = 'a'.repeat(100);
    const res = await setOwner({ name: ' ' + name100, email: 'a@example.com' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ owner_name: name100 });
  });

  it('rejects a malformed JSON body with 400', async () => {
    const res = await app.request(`/incidents/${id}/owner`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
  });

  it('leaves the owner unchanged after a rejected body', async () => {
    await setOwner({ name: 'Ada', email: 'ada@example.com' });
    await setOwner({ name: '', email: 'x@example.com' });
    const got = (await (await send('GET', `/incidents/${id}`)).json()) as IncidentRow;
    expect(got.owner_name).toBe('Ada');
  });

  it('404s for an unknown id', async () => {
    const res = await setOwner({ name: 'Ada', email: 'ada@example.com' }, 9999);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 9999 not found' });
  });

  it('404s for a non-numeric id', async () => {
    const res = await setOwner({ name: 'Ada', email: 'ada@example.com' }, 'abc');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident abc not found' });
  });

  it('does not change the responder', async () => {
    const set = (await (await setOwner({ name: 'Ada', email: 'ada@example.com' })).json()) as IncidentRow;
    expect(set.responder).toBe('sam');
    const cleared = (await (await setOwner(null)).json()) as IncidentRow;
    expect(cleared.responder).toBe('sam');
  });

  describe('timeline', () => {
    const notes = async () =>
      ((await (await send('GET', `/incidents/${id}/timeline`)).json()) as { kind: string; body: string }[]).filter(
        (e) => e.body.startsWith('Owner'),
      );
    const ada = { name: 'Ada', email: 'ada@example.com' };

    it('records set, change and clear', async () => {
      await setOwner(ada);
      await setOwner({ name: 'Bo', email: 'bo@example.com' });
      await setOwner(null);
      const got = await notes();
      expect(got.map((e) => e.kind)).toEqual(['note', 'note', 'note']);
      expect(got.map((e) => e.body)).toEqual([
        'Owner set to Ada <ada@example.com>',
        'Owner changed from Ada <ada@example.com> to Bo <bo@example.com>',
        'Owner cleared (was Bo <bo@example.com>)',
      ]);
    });

    it('adds nothing for the same owner, a case-differing email or clearing when unowned', async () => {
      await setOwner(null);
      await setOwner(ada);
      const before = timelineCount();
      await setOwner(ada);
      const res = await setOwner({ name: 'Ada', email: 'ADA@example.com' });
      expect(res.status).toBe(200);
      await setOwner(null);
      await setOwner(null);
      expect(timelineCount()).toBe(before + 1);
    });

    it('adds nothing for 404 or 400', async () => {
      const before = timelineCount();
      await setOwner(ada, 9999);
      await setOwner({ name: '', email: 'x@example.com' });
      expect(timelineCount()).toBe(before);
    });
  });
});
