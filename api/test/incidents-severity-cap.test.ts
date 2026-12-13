import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type IncidentRow } from '../src/db.js';

let app: Hono;
let t: Date;
let svc: number;
let other: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

type Created = IncidentRow & { severity_capped_from: string | null };
const post = async (extra: Record<string, unknown> = {}, service = svc) => {
  const res = await send('POST', '/incidents', {
    service_id: service,
    title: 'db down',
    severity: 'SEV1',
    ...extra,
  });
  return { res, body: (await res.json()) as Created };
};
const notes = async (id: number) =>
  ((await (await send('GET', `/incidents/${id}/timeline`)).json()) as { body: string }[]).map(
    (e) => e.body,
  );

const mkService = async (name: string) =>
  ((await (await send('POST', '/services', { name, owner_team: 'payments' })).json()) as {
    id: number;
  }).id;

// Windows cannot start in the past, so create at the initial t, then move the clock.
const window = async (service: number, startMin: number, endMin: number) => {
  const iso = (m: number) => new Date(t.getTime() + m * 60_000).toISOString();
  const res = await send('POST', `/services/${service}/maintenance`, {
    title: 'upgrade',
    starts_at: iso(startMin),
    ends_at: iso(endMin),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
};
const advance = (min: number) => {
  t = new Date(t.getTime() + min * 60_000);
};

beforeEach(async () => {
  t = new Date('2026-01-07T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
  svc = await mkService('checkout');
  other = await mkService('search');
});

describe('POST /incidents severity cap', () => {
  it.each(['SEV1', 'SEV2'])('caps %s to SEV3 in an active window', async (sev) => {
    await window(svc, 10, 60);
    advance(20);
    const { res, body } = await post({ severity: sev });
    expect(res.status).toBe(201);
    expect(body.severity).toBe('SEV3');
    expect(body.severity_capped_from).toBe(sev);
    expect(await notes(body.id)).toEqual([
      `Severity capped from ${sev} to SEV3: service is in planned maintenance`,
    ]);
  });

  it.each(['SEV3', 'SEV4'])('does not cap %s', async (sev) => {
    await window(svc, 10, 60);
    advance(20);
    const { body } = await post({ severity: sev });
    expect(body.severity).toBe(sev);
    expect(body.severity_capped_from).toBeNull();
    expect(await notes(body.id)).toEqual([]);
  });

  it("ignores another service's window", async () => {
    await window(other, 10, 60);
    advance(20);
    const { body } = await post();
    expect(body.severity).toBe('SEV1');
    expect(body.severity_capped_from).toBeNull();
  });

  it('does not cap in a scheduled window', async () => {
    await window(svc, 10, 60);
    advance(5);
    expect((await post()).body.severity).toBe('SEV1');
  });

  it('does not cap after a window completed', async () => {
    await window(svc, 10, 60);
    advance(90);
    expect((await post()).body.severity).toBe('SEV1');
  });

  it('does not cap in a canceled window', async () => {
    const id = await window(svc, 10, 60);
    advance(20);
    expect((await send('POST', `/maintenance/${id}/cancel`)).status).toBeLessThan(300);
    expect((await post()).body.severity).toBe('SEV1');
  });

  it('caps at starts_at but not at ends_at', async () => {
    await window(svc, 10, 60);
    advance(10);
    expect((await post()).body.severity).toBe('SEV3');
    advance(50);
    expect((await post()).body.severity).toBe('SEV1');
  });

  it('force_severity keeps the requested severity', async () => {
    await window(svc, 10, 60);
    advance(20);
    const { body } = await post({ force_severity: true });
    expect(body.severity).toBe('SEV1');
    expect(body.severity_capped_from).toBeNull();
    expect(await notes(body.id)).toEqual([]);
  });

  it('rejects a non-boolean force_severity', async () => {
    expect((await post({ force_severity: 'yes' })).res.status).toBe(400);
  });

  it('PATCH is never capped', async () => {
    await window(svc, 10, 60);
    advance(20);
    const { body } = await post({ severity: 'SEV2' });
    const res = await send('PATCH', `/incidents/${body.id}`, { severity: 'SEV1' });
    expect(((await res.json()) as IncidentRow).severity).toBe('SEV1');
  });

  it('still auto-assigns a capped incident', async () => {
    await send('POST', '/oncall/payments/rotation', {
      people: ['a', 'b'],
      rotation_start: '2026-01-05',
    });
    await window(svc, 10, 60);
    advance(20);
    const { body } = await post();
    expect(body.severity).toBe('SEV3');
    expect(body.responder).toBe('a');
  });
});

describe('POST /incidents force_severity bypass log', () => {
  const bypassLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => String(c[0])).filter((l: string) => l.includes('incident.severity_cap_bypassed'));

  it('logs one line when force_severity skips an active cap', async () => {
    const wid = await window(svc, 10, 60);
    advance(20);
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { body } = await post({ force_severity: true });
    expect(body.severity).toBe('SEV1');
    expect(bypassLines(spy)).toEqual([
      `incident.severity_cap_bypassed incident=${body.id} service=${svc} severity=SEV1 window=${wid}`,
    ]);
    spy.mockRestore();
  });

  it.each([
    ['no window', async () => {}, {}],
    ['a scheduled window', async () => { await window(svc, 10, 60); advance(5); }, {}],
    ['an ended window', async () => { await window(svc, 10, 60); advance(90); }, {}],
    ['SEV3', async () => { await window(svc, 10, 60); advance(20); }, { severity: 'SEV3' }],
    ["another service's window", async () => { await window(other, 10, 60); advance(20); }, {}],
  ])('logs no bypass with %s', async (_n, setup, extra) => {
    await setup();
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await post({ force_severity: true, ...extra });
    expect(bypassLines(spy)).toEqual([]);
    spy.mockRestore();
  });

  it('logs no bypass when the cap applies', async () => {
    await window(svc, 10, 60);
    advance(20);
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await post();
    expect(bypassLines(spy)).toEqual([]);
    spy.mockRestore();
  });
});
