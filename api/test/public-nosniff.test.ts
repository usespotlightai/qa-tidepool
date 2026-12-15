import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const nosniff = (res: Response) => res.headers.get('x-content-type-options');

describe('public routes nosniff', () => {
  it.each(['/public/status', '/public/incidents', '/public/uptime'])('sets it on 200 for %s', async (url) => {
    const res = await app.request(url);
    expect(res.status).toBe(200);
    expect(nosniff(res)).toBe('nosniff');
  });

  it.each([
    '/public/status?service_id=abc',
    '/public/incidents?service_id=0',
    '/public/uptime?days=0',
    '/public/uptime?days=91',
  ])('sets it on the 400 for %s', async (url) => {
    const res = await app.request(url);
    expect(res.status).toBe(400);
    expect(nosniff(res)).toBe('nosniff');
  });

  it.each(['/public/status', '/public/uptime'])('sets it on 304 for %s', async (url) => {
    const first = await app.request(url);
    const tag = first.headers.get('etag');
    expect(tag).not.toBeNull();
    const res = await app.request(url, { headers: { 'if-none-match': tag as string } });
    expect(res.status).toBe(304);
    expect(nosniff(res)).toBe('nosniff');
  });
});
