import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

type W = { id: number; title: string; description: string; starts_at: string; ends_at: string; state: string };

const HOUR = 3_600_000;
const UNSUPPORTED = { error: 'unsupported media type', detail: 'Content-Type must be application/json' };

let app: Hono;
let now: Date;
let id: number;

const at = (h: number): string => new Date(Date.UTC(2026, 5, 1, 12) + h * HOUR).toISOString();
const json = { 'content-type': 'application/json' };
const text = { 'content-type': 'text/plain' };
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) });
const patch = (path: string, headers: Record<string, string>, body: string | Blob) =>
  app.request(path, { method: 'PATCH', headers, body });
const url = () => `/maintenance/${id}`;
const current = async () => (await (await send('GET', url())).json()) as W;
const lines = (spy: ReturnType<typeof vi.spyOn>): string[] => spy.mock.calls.map((call: unknown[]) => String(call[0]));

beforeEach(async () => {
  now = new Date(at(0));
  app = createApp(openDb(':memory:'), { now: () => now });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const res = await send('POST', '/services/1/maintenance', { title: 'Upgrade', starts_at: at(1), ends_at: at(2) });
  id = ((await res.json()) as W).id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PATCH /maintenance/:id content type', () => {
  it('answers 415 for text/plain and changes nothing', async () => {
    const before = await current();
    const res = await patch(url(), text, '{"title":"New"}');
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(UNSUPPORTED);
    expect(await current()).toEqual(before);
  });

  it('answers 415 without a Content-Type', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const before = await current();
    // An untyped Blob, not a string: fetch types a string body as text/plain, so the header would not be missing.
    const res = await patch(url(), {}, new Blob(['{"title":"New"}']));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(UNSUPPORTED);
    expect(lines(info)).toContain('validation.unsupported_media_type method=PATCH path=/maintenance/:id content_type=');
    expect(await current()).toEqual(before);
  });

  it('accepts application/json, with parameters and any case too', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await patch(url(), json, '{"title":"New"}')).status).toBe(200);
    const res = await patch(url(), { 'content-type': 'Application/JSON; charset=utf-8' }, '{"description":"d"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, title: 'New', description: 'd' });
    expect(lines(log).filter((line) => line.includes('"event":"maintenance.updated"'))).toHaveLength(2);
  });

  it('checks the window first, then the content type, then the body', async () => {
    const unknown = await patch('/maintenance/9999', text, '{"title":"x"}');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'maintenance window 9999 not found' });
    expect((await patch('/maintenance/abc', text, '{"title":"x"}')).status).toBe(404);
    expect((await patch('/maintenance/9999', json, '{bad')).status).toBe(404);
    expect((await patch(url(), text, '{bad')).status).toBe(415);
    expect((await patch(url(), json, '{bad')).status).toBe(400);
    expect((await patch(url(), json, '')).status).toBe(400);
    expect((await patch(url(), json, '{}')).status).toBe(400);
  });

  it.each(['canceled', 'completed'])('answers 415, not 409, for a %s window', async (state) => {
    if (state === 'canceled') await send('POST', `${url()}/cancel`);
    else now = new Date(at(3));
    expect((await current()).state).toBe(state);
    expect((await patch(url(), text, '{"title":"x"}')).status).toBe(415);
    expect((await patch(url(), json, '{"title":"x"}')).status).toBe(409);
  });

  it('logs a rejection with the route pattern and the content type, never the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await patch(url(), { 'content-type': 'text/plain; charset=utf-8' }, '{"title":"Secret title"}');
    const logged = lines(info);
    expect(logged).toContain(
      'validation.unsupported_media_type method=PATCH path=/maintenance/:id content_type=text/plain; charset=utf-8',
    );
    expect(logged.join('\n')).not.toContain('Secret title');
  });

  it('does not overwrite a newer change while its own body is still arriving', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const reading = new Promise<void>((resolve) => (started = resolve));
    const slow = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          started();
          await released;
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ ends_at: at(3) })));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const init: RequestInit & { duplex: 'half' } = { method: 'PATCH', headers: json, body: slow, duplex: 'half' };
    const first = app.request(url(), init);
    await reading;
    expect((await send('PATCH', url(), { title: 'Newer' })).status).toBe(200);
    release();
    expect((await first).status).toBe(200);
    expect(await current()).toMatchObject({ title: 'Newer', ends_at: at(3) });
  });
});
