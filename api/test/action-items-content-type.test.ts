import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type ActionItemRow } from '../src/db.js';

let app: Hono;
let itemId: number;
let pmId: number;

const json = { 'content-type': 'application/json' };
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) });
const patch = (path: string, headers: Record<string, string>, body: string) =>
  app.request(path, { method: 'PATCH', headers, body });
const url = () => `/action-items/${itemId}`;
const current = async () => (await (await send('GET', '/action-items')).json()) as ActionItemRow[];

beforeEach(async () => {
  let tick = 0;
  app = createApp(openDb(':memory:'), { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const inc = ((await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pmId = ((await (await send('POST', `/incidents/${inc}/postmortem`)).json()) as { id: number }).id;
  const res = await send('POST', `/postmortems/${pmId}/action-items`, {
    title: 'Add alert',
    owner_email: 'a@example.io',
    due_date: '2026-03-01',
  });
  itemId = ((await res.json()) as ActionItemRow).id;
});

describe('PATCH /action-items/:id content type', () => {
  it('answers 415 for text/plain and changes nothing', async () => {
    const res = await patch(url(), { 'content-type': 'text/plain' }, '{"title":"New"}');
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect((await current())[0]).toMatchObject({ title: 'Add alert', status: 'open' });
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await patch(url(), {}, '{"title":"New"}')).status).toBe(415);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await patch(url(), json, '{"title":"New"}')).status).toBe(200);
    const res = await patch(url(), { 'content-type': 'Application/JSON; charset=utf-8' }, '{"status":"done"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: 'New', status: 'done' });
  });

  it('checks the item first, then the body', async () => {
    expect((await patch('/action-items/9999', { 'content-type': 'text/plain' }, '{"title":"x"}')).status).toBe(404);
    expect((await patch(url(), json, '{bad')).status).toBe(400);
  });
});

describe('POST /postmortems/:id/action-items content type', () => {
  const body = '{"title":"New","owner_email":"b@example.io","due_date":"2026-04-01"}';
  const post = (path: string, headers: Record<string, string>, b: string) =>
    app.request(path, { method: 'POST', headers, body: b });
  const path = () => `/postmortems/${pmId}/action-items`;

  it('answers 415 for text/plain and creates nothing', async () => {
    const res = await post(path(), { 'content-type': 'text/plain' }, body);
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect(await current()).toHaveLength(1);
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await post(path(), {}, body)).status).toBe(415);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await post(path(), json, body)).status).toBe(201);
    expect((await post(path(), { 'content-type': 'Application/JSON; charset=utf-8' }, body)).status).toBe(201);
  });

  it('checks the postmortem first, then the body', async () => {
    expect((await post('/postmortems/9999/action-items', { 'content-type': 'text/plain' }, body)).status).toBe(404);
    expect((await post(path(), json, '{bad')).status).toBe(400);
  });
});
