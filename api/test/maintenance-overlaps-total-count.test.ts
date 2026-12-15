import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const post = (path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('GET /maintenance/overlaps X-Total-Count', () => {
  it('sends the count on a 200 with overlapping windows', async () => {
    const svc = (await (await post('/services', { name: 'api', owner_team: 't' })).json()) as { id: number };
    const start = Date.now() + 3_600_000;
    const start1 = new Date(start).toISOString();
    const end1 = new Date(start + 3_600_000).toISOString();
    const start2 = new Date(start + 7_200_000).toISOString();
    const end2 = new Date(start + 10_800_000).toISOString();

    await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade 1',
      starts_at: start1,
      ends_at: end1,
    });
    await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade 2',
      starts_at: start2,
      ends_at: end2,
    });

    const from = new Date(start).toISOString();
    const to = new Date(start + 12_600_000).toISOString();
    const res = await app.request(`/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('sends 0 when there are no overlapping windows', async () => {
    const svc = (await (await post('/services', { name: 'api', owner_team: 't' })).json()) as { id: number };
    const start = Date.now() + 3_600_000;
    await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade',
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + 3_600_000).toISOString(),
    });

    const from = new Date(start - 7_200_000).toISOString();
    const to = new Date(start - 3_600_000).toISOString();
    const res = await app.request(`/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('filters by service_id', async () => {
    const svc1 = (await (await post('/services', { name: 'api', owner_team: 't' })).json()) as { id: number };
    const svc2 = (await (await post('/services', { name: 'web', owner_team: 't' })).json()) as { id: number };
    const start = Date.now() + 3_600_000;
    const start1 = new Date(start).toISOString();
    const end1 = new Date(start + 3_600_000).toISOString();

    await post(`/services/${svc1.id}/maintenance`, {
      title: 'Upgrade 1',
      starts_at: start1,
      ends_at: end1,
    });
    await post(`/services/${svc2.id}/maintenance`, {
      title: 'Upgrade 2',
      starts_at: start1,
      ends_at: end1,
    });

    const from = new Date(start).toISOString();
    const to = new Date(start + 7_200_000).toISOString();
    const res = await app.request(
      `/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&service_id=${svc1.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('excludes canceled windows from both array and count', async () => {
    const svc = (await (await post('/services', { name: 'api', owner_team: 't' })).json()) as { id: number };
    const start = Date.now() + 3_600_000;
    const start1 = new Date(start).toISOString();
    const end1 = new Date(start + 3_600_000).toISOString();

    const created1 = await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade 1',
      starts_at: start1,
      ends_at: end1,
    });
    const { id: id1 } = (await created1.json()) as { id: number };
    await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade 2',
      starts_at: new Date(start + 7_200_000).toISOString(),
      ends_at: new Date(start + 10_800_000).toISOString(),
    });

    await app.request(`/maintenance/${id1}/cancel`, { method: 'POST' });

    const from = new Date(start).toISOString();
    const to = new Date(start + 12_600_000).toISOString();
    const res = await app.request(`/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('1');
    const body = (await res.json()) as unknown[];
    expect(body).toHaveLength(1);
  });

  it('omits the header on a 400 for a bad range', async () => {
    const from = new Date(Date.now() + 7_200_000).toISOString();
    const to = new Date(Date.now() + 3_600_000).toISOString();
    const res = await app.request(`/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});
