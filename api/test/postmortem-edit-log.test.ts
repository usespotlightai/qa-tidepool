import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;
let clock: Date;
let postmortemId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const makePostmortem = async (): Promise<number> => {
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  return (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
};

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  postmortemId = await makePostmortem();
  logSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PATCH /postmortems/:id log edited', () => {
  it('logs postmortem.edited with fields=summary,timeline when both are changed', async () => {
    const res = await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: 'new summary',
      timeline: [{ at: '2026-06-15T12:00:00Z', kind: 'note' as const, text: 'entry' }],
    });
    expect(res.status).toBe(200);

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(1);
    expect(String(editedCalls[0][0])).toMatch(/^postmortem\.edited postmortem_id=\d+ fields=summary,timeline$/);
  });

  it('contains no summary text or impact text in the log line', async () => {
    const distinctiveText = 'this-is-a-distinctive-string-for-testing';
    const res = await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: distinctiveText,
      impact: distinctiveText,
    });
    expect(res.status).toBe(200);

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(1);
    const logLine = String(editedCalls[0][0]);
    expect(logLine).not.toContain(distinctiveText);
  });

  it('logs postmortem.edited with fields=- when no actual changes', async () => {
    // First, patch to set initial values
    const res1 = await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: 'summary',
      impact: 'impact',
      root_cause: 'root_cause',
    });
    expect(res1.status).toBe(200);
    logSpy.mockClear();

    // Patch with same values
    const res2 = await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: 'summary',
    });
    expect(res2.status).toBe(200);

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(1);
    expect(String(editedCalls[0][0])).toMatch(/^postmortem\.edited postmortem_id=\d+ fields=-$/);
  });

  it('logs postmortem.edit_rejected when patching a published postmortem', async () => {
    // Set required fields and publish
    await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: 'summary',
      impact: 'impact',
      root_cause: 'root_cause',
    });
    await send('POST', `/postmortems/${postmortemId}/submit`);
    await send('POST', `/postmortems/${postmortemId}/publish`);
    logSpy.mockClear();

    // Try to patch
    const res = await send('PATCH', `/postmortems/${postmortemId}`, {
      summary: 'new summary',
    });
    expect(res.status).toBe(409);

    // Should log edit_rejected, not edited
    const editRejectedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edit_rejected'),
    );
    expect(editRejectedCalls).toHaveLength(1);
    expect(String(editRejectedCalls[0][0])).toContain('reason=published');

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(0);
  });

  it('does not log postmortem.edited on 400 (too long)', async () => {
    const res = await send('PATCH', `/postmortems/${postmortemId}`, {
      impact: 'x'.repeat(10001),
    });
    expect(res.status).toBe(400);

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(0);
  });

  it.each(['summary', 'impact', 'root_cause'])('logs postmortem.rejected reason=too_long field=%s on an over-long %s', async (field) => {
    const res = await send('PATCH', `/postmortems/${postmortemId}`, { [field]: 'x'.repeat(10001) });
    expect(res.status).toBe(400);

    const rejectedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.rejected'),
    );
    expect(rejectedCalls).toHaveLength(1);
    expect(String(rejectedCalls[0][0])).toBe(`postmortem.rejected postmortem_id=${postmortemId} action=patch reason=too_long field=${field}`);
  });

  it('does not log reason=too_long for an empty summary', async () => {
    const res = await send('PATCH', `/postmortems/${postmortemId}`, { summary: '   ' });
    expect(res.status).toBe(400);

    const rejectedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.rejected'),
    );
    expect(rejectedCalls).toHaveLength(0);
  });

  it('logs postmortem.edited with correct field order', async () => {
    const res = await send('PATCH', `/postmortems/${postmortemId}`, {
      timeline: [{ at: '2026-06-15T12:00:00Z', kind: 'note' as const, text: 'entry' }],
      summary: 'summary',
      root_cause: 'root_cause',
    });
    expect(res.status).toBe(200);

    const editedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem.edited'),
    );
    expect(editedCalls).toHaveLength(1);
    // Order should be: summary, impact, root_cause, timeline
    expect(String(editedCalls[0][0])).toMatch(/^postmortem\.edited postmortem_id=\d+ fields=summary,root_cause,timeline$/);
  });
});
