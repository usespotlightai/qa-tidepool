import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addTimelineEntry } from '../src/timeline.js';

let app: Hono;
let id: number;
let db: Db;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2030-05-06T07:08:09.000Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  id = ((await (await send('POST', '/incidents', { service_id: 1, title: 'db down', severity: 'SEV1' })).json()) as { id: number }).id;
});

describe('GET /incidents/:id/timeline ?kind= filter', () => {
  describe('filtering by kind', () => {
    beforeEach(async () => {
      // Add entries of different kinds
      addTimelineEntry(db, id, 'note', 'First note');
      addTimelineEntry(db, id, 'status_change', 'Status changed');
      addTimelineEntry(db, id, 'escalation', 'Escalated');
      addTimelineEntry(db, id, 'notification', 'Sent notification');
      addTimelineEntry(db, id, 'note', 'Second note');
    });

    it('returns only note entries when kind=note', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(2);
      expect(entries.every((e) => e.kind === 'note')).toBe(true);
    });

    it('returns only status_change entries when kind=status_change', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=status_change`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(1);
      expect(entries[0]?.kind).toBe('status_change');
    });

    it('returns only escalation entries when kind=escalation', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=escalation`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(1);
      expect(entries[0]?.kind).toBe('escalation');
    });

    it('returns only notification entries when kind=notification', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=notification`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(1);
      expect(entries[0]?.kind).toBe('notification');
    });
  });

  describe('X-Total-Count with kind filter', () => {
    beforeEach(async () => {
      // Add entries
      addTimelineEntry(db, id, 'note', 'First note');
      addTimelineEntry(db, id, 'status_change', 'Status changed');
      addTimelineEntry(db, id, 'note', 'Second note');
      addTimelineEntry(db, id, 'escalation', 'Escalated');
    });

    it('X-Total-Count equals the filtered count', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(2);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });

    it('X-Total-Count stays the full filtered count with limit=1', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&limit=1`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(1);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });
  });

  describe('kind combines with other filters', () => {
    beforeEach(() => {
      // Create entries with timestamps to test since
      const baseTime = new Date('2026-06-15T10:00:00.000Z');
      addTimelineEntry(db, id, 'note', 'Early note', undefined, new Date(baseTime.getTime() - 3600000));
      addTimelineEntry(db, id, 'note', 'First note', undefined, baseTime);
      addTimelineEntry(db, id, 'status_change', 'Status changed', undefined, new Date(baseTime.getTime() + 3600000));
      addTimelineEntry(db, id, 'note', 'Second note', undefined, new Date(baseTime.getTime() + 7200000));
      addTimelineEntry(db, id, 'escalation', 'Escalated', undefined, new Date(baseTime.getTime() + 10800000));
    });

    it('combines with since', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&since=2026-06-15T10:00:00.000Z`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { body: string }[];
      expect(entries.length).toBe(2);
      expect(entries.map((e) => e.body)).toEqual(['First note', 'Second note']);
    });

    it('combines with offset', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&offset=1`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { body: string }[];
      expect(entries.length).toBe(2);
      expect(entries[0]?.body).toBe('First note');
    });

    it('combines with order=desc', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&order=desc`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { body: string }[];
      expect(entries.length).toBe(3);
      expect(entries[0]?.body).toBe('Second note');
    });

    it('combines with limit', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&limit=1`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { body: string }[];
      expect(entries.length).toBe(1);
      expect(res.headers.get('X-Total-Count')).toBe('3');
    });
  });

  describe('invalid kind values', () => {
    it('rejects unknown kind with 400 invalid request', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=bogus`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: unknown[] };
      expect(body.error).toBe('invalid request');
    });

    it('rejects empty kind value with 400', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: unknown[] };
      expect(body.error).toBe('invalid request');
    });

    it('rejects repeated kind with 400', async () => {
      const res = await send('GET', `/incidents/${id}/timeline?kind=note&kind=status_change`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: unknown[] };
      expect(body.error).toBe('invalid request');
    });
  });

  describe('edge cases', () => {
    it('valid kind with zero matching entries returns empty array and X-Total-Count: 0', async () => {
      addTimelineEntry(db, id, 'note', 'A note');
      const res = await send('GET', `/incidents/${id}/timeline?kind=escalation`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe('0');
    });

    it('404 for missing incident wins over bad kind', async () => {
      const res = await send('GET', '/incidents/999/timeline?kind=bogus');
      expect(res.status).toBe(404);
    });

    it('304 on matching If-None-Match carries the filtered total', async () => {
      addTimelineEntry(db, id, 'note', 'A note');
      addTimelineEntry(db, id, 'escalation', 'An escalation');
      const getRes = await send('GET', `/incidents/${id}/timeline?kind=note`);
      const etag = getRes.headers.get('ETag')!;
      const total = getRes.headers.get('X-Total-Count')!;

      const conditionalRes = await app.request(`/incidents/${id}/timeline?kind=note`, {
        headers: { 'if-none-match': etag },
      });
      expect(conditionalRes.status).toBe(304);
      expect(conditionalRes.headers.get('X-Total-Count')).toBe(total);
    });

    it('no kind behaves exactly as before', async () => {
      addTimelineEntry(db, id, 'note', 'A note');
      addTimelineEntry(db, id, 'status_change', 'A status change');
      const res = await send('GET', `/incidents/${id}/timeline`);
      expect(res.status).toBe(200);
      const entries = (await res.json()) as { kind: string }[];
      expect(entries.length).toBe(2);
      expect(res.headers.get('X-Total-Count')).toBe('2');
    });
  });
});
