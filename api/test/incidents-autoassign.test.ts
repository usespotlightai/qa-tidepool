import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type IncidentRow } from '../src/db.js';

let app: Hono;
let t: Date;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const post = (extra: Record<string, unknown> = {}, service = serviceId) =>
  send('POST', '/incidents', {
    service_id: service,
    title: 'db down',
    severity: 'SEV2',
    ...extra,
  });

beforeEach(async () => {
  t = new Date('2026-01-07T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
  const res = await send('POST', '/services', {
    name: 'checkout',
    owner_team: 'payments',
  });
  serviceId = ((await res.json()) as { id: number }).id;
  await send('POST', '/oncall/payments/rotation', {
    people: ['a', 'b', 'c'],
    rotation_start: '2026-01-05',
  });
});

describe('POST /incidents auto-assign', () => {
  it('stops assigning after the team rotation is deleted, keeping earlier responders', async () => {
    const before = (await (await post()).json()) as IncidentRow;
    expect(before.responder).toBe('a');
    expect((await send('DELETE', '/oncall/payments/rotation')).status).toBe(204);
    const after = (await (await post()).json()) as IncidentRow;
    expect(after.responder).toBeNull();
    const got = (await (await send('GET', `/incidents/${before.id}`)).json()) as IncidentRow;
    expect(got.responder).toBe('a');
  });

  it('assigns the current on-call person', async () => {
    const res = await post();
    expect(res.status).toBe(201);
    const inc = (await res.json()) as IncidentRow;
    expect(inc.responder).toBe('a');
    const got = (await (await send('GET', `/incidents/${inc.id}`)).json()) as IncidentRow;
    expect(got.responder).toBe('a');
  });

  it('explicit responder wins', async () => {
    const inc = (await (await post({ responder: 'zed' })).json()) as IncidentRow;
    expect(inc.responder).toBe('zed');
  });

  it('leaves responder null when the team has no rotation', async () => {
    const s = await send('POST', '/services', {
      name: 'search',
      owner_team: 'search',
    });
    const sid = ((await s.json()) as { id: number }).id;
    const res = await post({}, sid);
    expect(res.status).toBe(201);
    expect(((await res.json()) as IncidentRow).responder).toBeNull();
  });

  it('switches person at the week boundary', async () => {
    t = new Date('2026-01-11T23:59:59.999Z');
    expect(((await (await post()).json()) as IncidentRow).responder).toBe('a');
    t = new Date('2026-01-12T00:00:00Z');
    expect(((await (await post()).json()) as IncidentRow).responder).toBe('b');
  });

  it('leaves responder null before rotation_start', async () => {
    t = new Date('2026-01-04T00:00:00Z');
    expect(((await (await post()).json()) as IncidentRow).responder).toBeNull();
  });

  it('rejects an empty responder instead of auto-assigning', async () => {
    expect((await post({ responder: '' })).status).toBe(400);
  });

  describe('per-service rotation', () => {
    const putRotation = (start_date: string) =>
      send('PUT', `/services/${serviceId}/rotation`, {
        people: [
          { name: 'Sam', email: 'sam@example.com' },
          { name: 'Tia', email: 'tia@example.com' },
        ],
        handover_weekday: 'monday',
        start_date,
      });

    it('wins over the team rotation', async () => {
      expect((await putRotation('2026-01-05')).status).toBe(200);
      expect(((await (await post()).json()) as IncidentRow).responder).toBe('Sam');
    });

    it('falls back to the team rotation when the service has none', async () => {
      expect(((await (await post()).json()) as IncidentRow).responder).toBe('a');
    });

    it('falls to the team rotation when it has not started', async () => {
      await putRotation('2026-02-02');
      expect(((await (await post()).json()) as IncidentRow).responder).toBe('a');
    });

    it('falls to null when not started and no team rotation', async () => {
      const s = await send('POST', '/services', { name: 'search', owner_team: 'search' });
      const sid = ((await s.json()) as { id: number }).id;
      await send('PUT', `/services/${sid}/rotation`, {
        people: [{ name: 'Sam', email: 'sam@example.com' }],
        handover_weekday: 'monday',
        start_date: '2026-02-02',
      });
      expect(((await (await post({}, sid)).json()) as IncidentRow).responder).toBeNull();
    });

    it('explicit responder wins', async () => {
      await putRotation('2026-01-05');
      expect(((await (await post({ responder: 'zed' })).json()) as IncidentRow).responder).toBe('zed');
    });

    it('changes person after handover', async () => {
      await putRotation('2026-01-05');
      t = new Date('2026-01-11T23:59:59.999Z');
      expect(((await (await post()).json()) as IncidentRow).responder).toBe('Sam');
      t = new Date('2026-01-12T00:00:00Z');
      expect(((await (await post()).json()) as IncidentRow).responder).toBe('Tia');
    });
  });
});
