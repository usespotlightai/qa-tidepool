import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

type Service = { id: number; name: string; owner_team: string; slo_target: number };

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (): Promise<Service> =>
  (await (await send('POST', '/services', { name: 'checkout', owner_team: 'payments' })).json()) as Service;

describe('service slo_target', () => {
  it('defaults to 99.9 on POST, GET and list', async () => {
    const s = await create();
    expect(s.slo_target).toBe(99.9);
    expect(((await (await send('GET', `/services/${s.id}`)).json()) as Service).slo_target).toBe(99.9);
    expect(((await (await send('GET', '/services')).json()) as Service[]).map((x) => x.slo_target)).toEqual([99.9]);
  });

  it.each([90, 99.95, 99.999])('sets %s alone and persists it', async (slo_target) => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { slo_target });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...s, slo_target });
    expect(await (await send('GET', `/services/${s.id}`)).json()).toEqual({ ...s, slo_target });
  });

  it('keeps the target when other fields are patched', async () => {
    const s = await create();
    await send('PATCH', `/services/${s.id}`, { slo_target: 99.5 });
    const res = await send('PATCH', `/services/${s.id}`, { owner_team: 'infra' });
    expect(((await res.json()) as Service).slo_target).toBe(99.5);
  });

  it.each([
    ['below range', 89.99],
    ['above range', 100],
    ['string', '99'],
    ['null', null],
    ['boolean', true],
  ])('returns 400 for %s', async (_label, slo_target) => {
    const s = await create();
    const res = await send('PATCH', `/services/${s.id}`, { slo_target });
    expect(res.status).toBe(400);
    expect(((await (await send('GET', `/services/${s.id}`)).json()) as Service).slo_target).toBe(99.9);
  });
});
