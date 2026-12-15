import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import type { Db } from '../src/db.js';

type Service = {
  id: number;
  name: string;
  owner_team: string;
  priority: number;
  escalation_timeout_minutes: number;
  slo_target: number;
  archived_at: string | null;
};

let app: Hono;
let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (name = 'checkout', owner_team = 'payments'): Promise<Service> => {
  const res = await send('POST', '/services', { name, owner_team });
  return (await res.json()) as Service;
};

describe('Service name line break validation', () => {
  describe('POST /services line break rejection', () => {
    it('rejects name with LF (\\n) in middle', async () => {
      const res = await send('POST', '/services', { name: 'web\nservice', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects name with CR (\\r) in middle', async () => {
      const res = await send('POST', '/services', { name: 'web\rservice', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects name with CRLF (\\r\\n) in middle', async () => {
      const res = await send('POST', '/services', { name: 'web\r\nservice', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects name with U+2028 (line separator) in middle', async () => {
      const res = await send('POST', '/services', { name: 'web service', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects name with U+2029 (paragraph separator) in middle', async () => {
      const res = await send('POST', '/services', { name: 'web service', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects name with trailing LF before trim would remove it', async () => {
      const res = await send('POST', '/services', { name: 'web\n', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
    });

    it('rejects name with leading space and LF (tests trim order)', async () => {
      const res = await send('POST', '/services', { name: ' web\n', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
    });

    it('does not create a service on 400 for line breaks', async () => {
      const res = await send('POST', '/services', { name: 'web\nservice', owner_team: 'payments' });
      expect(res.status).toBe(400);
      const list = (await (await send('GET', '/services')).json()) as Service[];
      expect(list).toHaveLength(0);
    });

    it('accepts name with internal spaces', async () => {
      const res = await send('POST', '/services', { name: 'web service', owner_team: 'payments' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as Service).name).toBe('web service');
    });

    it('accepts name with internal tabs', async () => {
      const res = await send('POST', '/services', { name: 'web\tservice', owner_team: 'payments' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as Service).name).toBe('web\tservice');
    });

    it('accepts name with U+0085 (NEL) - out of scope', async () => {
      const res = await send('POST', '/services', { name: 'web\u0085service', owner_team: 'payments' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as Service).name).toBe('web\u0085service');
    });
  });

  describe('PATCH /services/:id line break rejection', () => {
    it('rejects PATCH with LF in name', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'web\nservice' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual(['name']);
    });

    it('rejects PATCH with CR in name', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'web\rservice' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
    });

    it('rejects PATCH with U+2028 in name', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'web service' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
    });

    it('rejects PATCH with U+2029 in name', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'web service' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid request');
    });

    it('leaves row unchanged on PATCH 400 for line break in name', async () => {
      const s = await create();
      await send('PATCH', `/services/${s.id}`, { name: 'web\nservice' });
      const updated = await send('GET', `/services/${s.id}`);
      expect(updated.status).toBe(200);
      expect(((await updated.json()) as Service).name).toBe('checkout');
    });

    it('accepts PATCH that omits name on a service with legacy line break in stored name', async () => {
      const longName = 'x\ny';
      const info = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(longName, 'payments');
      const id = Number(info.lastInsertRowid);
      const res = await send('PATCH', `/services/${id}`, { priority: 2 });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Service;
      expect(body.name).toBe(longName);
      expect(body.priority).toBe(2);
    });

    it('accepts normal PATCH to name without line breaks', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'newname' });
      expect(res.status).toBe(200);
      expect(((await res.json()) as Service).name).toBe('newname');
    });
  });

  describe('Regression tests', () => {
    it('normal POST flow still works', async () => {
      const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
      expect(res.status).toBe(201);
      const service = (await res.json()) as Service;
      expect(service.name).toBe('checkout');
    });

    it('POST with leading/trailing spaces trims correctly', async () => {
      const res = await send('POST', '/services', { name: '  checkout  ', owner_team: 'payments' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as Service).name).toBe('checkout');
    });

    it('PATCH normal update works', async () => {
      const s = await create();
      const res = await send('PATCH', `/services/${s.id}`, { name: 'newname', owner_team: 'infra' });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Service;
      expect(body.name).toBe('newname');
      expect(body.owner_team).toBe('infra');
    });
  });
});
