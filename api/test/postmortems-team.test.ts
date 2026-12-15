import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const service = async (name: string, owner_team: string) =>
  (await json<{ id: number }>(await send('POST', '/services', { name, owner_team }))).id;
const postmortem = async (svc: number) => {
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const id = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  return { id, inc };
};
const ids = async (qs: string) => (await json<{ id: number }[]>(await send('GET', `/postmortems${qs}`))).map((p) => p.id);

let svcA: number;
let svcB: number;
let pmA: { id: number; inc: number };
let pmB: { id: number; inc: number };

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  svcA = await service('checkout', 'platform');
  svcB = await service('search', 'growth');
  pmA = await postmortem(svcA);
  pmB = await postmortem(svcB);
});

describe('GET /postmortems?team=', () => {
  it('returns only postmortems of that team', async () => {
    expect(await ids('?team=platform')).toEqual([pmA.id]);
    expect(await ids('?team=growth')).toEqual([pmB.id]);
  });

  it('unknown team is 200 [] with X-Total-Count 0', async () => {
    const res = await send('GET', '/postmortems?team=nope');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('is case-sensitive', async () => {
    expect(await ids('?team=Platform')).toEqual([]);
  });

  it('trims whitespace', async () => {
    expect(await ids('?team=%20platform%20')).toEqual([pmA.id]);
  });

  it('rejects a blank team', async () => {
    expect((await send('GET', '/postmortems?team=')).status).toBe(400);
    expect((await send('GET', '/postmortems?team=%20')).status).toBe(400);
  });

  it('rejects a repeated team', async () => {
    expect((await send('GET', '/postmortems?team=platform&team=growth')).status).toBe(400);
  });

  it('is ANDed with the other filters', async () => {
    expect(await ids(`?team=platform&service_id=${svcA}`)).toEqual([pmA.id]);
    expect(await ids(`?team=platform&service_id=${svcB}`)).toEqual([]);
    expect(await ids('?team=platform&state=draft')).toEqual([pmA.id]);
    expect(await ids('?team=platform&state=published')).toEqual([]);
    expect(await ids(`?team=platform&incident_id=${pmA.inc}`)).toEqual([pmA.id]);
    expect(await ids(`?team=platform&incident_id=${pmB.inc}`)).toEqual([]);
  });

  it('counts X-Total-Count before limit and offset', async () => {
    await postmortem(svcA);
    await postmortem(svcA);
    const res = await send('GET', '/postmortems?team=platform&limit=1&offset=1');
    expect(res.headers.get('x-total-count')).toBe('3');
    expect((await json<unknown[]>(res)).length).toBe(1);
  });

  it('logs the team', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', '/postmortems?team=platform');
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(lines.some((l) => l.startsWith('postmortems.listed') && l.includes('team=platform'))).toBe(true);
  });
});
