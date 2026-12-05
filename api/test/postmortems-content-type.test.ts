import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pmId: number;

const json = { 'content-type': 'application/json' };
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) });
const patch = (path: string, headers: Record<string, string>, body: string) =>
  app.request(path, { method: 'PATCH', headers, body });
const url = () => `/postmortems/${pmId}`;
const summary = async () => ((await (await send('GET', url())).json()) as { summary: string }).summary;

beforeEach(async () => {
  let tick = 0;
  app = createApp(openDb(':memory:'), { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const inc = ((await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pmId = ((await (await send('POST', `/incidents/${inc}/postmortem`)).json()) as { id: number }).id;
  await send('PATCH', url(), { summary: 'Old', impact: 'i', root_cause: 'r' });
});

describe('PATCH /postmortems/:id content type', () => {
  it('answers 415 for text/plain and changes nothing', async () => {
    const res = await patch(url(), { 'content-type': 'text/plain' }, '{"summary":"New"}');
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect(await summary()).toBe('Old');
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await patch(url(), {}, '{"summary":"New"}')).status).toBe(415);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await patch(url(), json, '{"summary":"New"}')).status).toBe(200);
    const res = await patch(url(), { 'content-type': 'Application/JSON; charset=utf-8' }, '{"summary":"Newer"}');
    expect(res.status).toBe(200);
    expect(await summary()).toBe('Newer');
  });

  it('checks the postmortem first, then the body', async () => {
    expect((await patch('/postmortems/9999', { 'content-type': 'text/plain' }, '{"summary":"x"}')).status).toBe(404);
    expect((await patch(url(), json, '{bad')).status).toBe(400);
  });

  it('answers 415 before the published 409', async () => {
    await send('POST', `${url()}/submit`);
    await send('POST', `${url()}/publish`);
    expect((await patch(url(), { 'content-type': 'text/plain' }, '{"summary":"x"}')).status).toBe(415);
    expect((await patch(url(), json, '{"summary":"x"}')).status).toBe(409);
  });
});
