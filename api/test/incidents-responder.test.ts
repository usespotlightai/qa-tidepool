import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (extra: Record<string, unknown>) =>
  send('POST', '/incidents', { service_id: serviceId, title: 'db down', severity: 'SEV2', ...extra });

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-07T12:00:00Z') });
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await res.json()) as { id: number }).id;
});
afterEach(() => warn.mockRestore());

const created = async (extra: Record<string, unknown>): Promise<{ id: number }> =>
  (await (await post(extra)).json()) as { id: number };

describe('responder / deprecated assignee alias', () => {
  it('POST with responder returns responder and no assignee key', async () => {
    const res = await post({ responder: 'ann' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.responder).toBe('ann');
    expect('assignee' in body).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('POST with assignee alone works and logs a deprecation warning', async () => {
    const res = await post({ assignee: 'ann' });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { responder: string }).responder).toBe('ann');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated field assignee used'));
  });

  it('POST with both: equal is fine, different is 400', async () => {
    expect((await post({ responder: 'ann', assignee: 'ann' })).status).toBe(201);
    const res = await post({ responder: 'ann', assignee: 'bob' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'responder and assignee must match' });
  });

  it('PATCH accepts responder and assignee alias, clears with null, rejects mismatches', async () => {
    const { id } = await created({ responder: 'ann' });
    let res = await send('PATCH', `/incidents/${id}`, { responder: 'bob' });
    expect(((await res.json()) as { responder: string }).responder).toBe('bob');
    res = await send('PATCH', `/incidents/${id}`, { assignee: 'cy' });
    expect(((await res.json()) as { responder: string }).responder).toBe('cy');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated field assignee used'));
    res = await send('PATCH', `/incidents/${id}`, { responder: 'x', assignee: 'y' });
    expect(res.status).toBe(400);
    res = await send('PATCH', `/incidents/${id}`, { responder: 'x', assignee: null });
    expect(res.status).toBe(400);
    res = await send('PATCH', `/incidents/${id}`, { assignee: null });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { responder: string | null }).responder).toBeNull();
  });

  it('public status never exposes responder or assignee', async () => {
    await post({ responder: 'ann' });
    const text = await (await send('GET', '/public/status')).text();
    expect(text).not.toContain('responder');
    expect(text).not.toContain('assignee');
  });

  it('GET ?assignee= filters like ?responder= and warns; a mismatch is 400', async () => {
    const a = await created({ responder: 'sam' });
    await created({ responder: 'ann' });
    const ids = async (q: string) =>
      ((await (await send('GET', `/incidents${q}`)).json()) as Array<{ id: number }>).map((i) => i.id);
    expect(await ids('?assignee=SAM')).toEqual([a.id]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated field assignee used'));
    expect(await ids('?responder=sam&assignee=sam')).toEqual([a.id]);
    const res = await send('GET', '/incidents?responder=sam&assignee=ann');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'responder and assignee must match' });
  });
  describe('100-character cap', () => {
    const at = 'x'.repeat(100);
    const over = 'x'.repeat(101);

    it('POST accepts 100 and refuses 101 for responder and assignee', async () => {
      expect((await post({ responder: at })).status).toBe(201);
      expect((await post({ assignee: at })).status).toBe(201);
      for (const key of ['responder', 'assignee']) {
        const res = await post({ [key]: over });
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe('invalid request');
      }
      const list = (await (await send('GET', '/incidents')).json()) as unknown[];
      expect(list).toHaveLength(2);
    });

    it('counts after trimming and stores the trimmed value', async () => {
      const res = await post({ responder: `  ${at}  ` });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { responder: string }).responder).toBe(at);
    });

    it('PATCH accepts 100, refuses 101, and null still clears', async () => {
      const { id } = await created({ responder: 'ann' });
      for (const key of ['responder', 'assignee']) {
        expect((await send('PATCH', `/incidents/${id}`, { [key]: over })).status).toBe(400);
      }
      expect((await send('PATCH', `/incidents/${id}`, { responder: at })).status).toBe(200);
      const res = await send('PATCH', `/incidents/${id}`, { responder: null });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { responder: unknown }).responder).toBeNull();
    });

    it('does not cap the GET list filter', async () => {
      for (const key of ['responder', 'assignee']) {
        const res = await send('GET', `/incidents?${key}=${over}`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
      }
    });
  });
});
