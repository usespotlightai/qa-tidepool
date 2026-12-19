import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addEscalation } from '../src/escalations.js';
import { addTimelineEntry } from '../src/timeline.js';

let app: Hono;
let db: Db;
let tick: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mkIncident = async (severity: string, resolved: boolean): Promise<number> => {
  const res = await send('POST', '/incidents', { service_id: 1, title: 'x', severity });
  const id = ((await res.json()) as { id: number }).id;
  if (resolved) {
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
  }
  return id;
};

const valid = { at: '2026-01-01T00:00:00.000Z', kind: 'note', text: 'hi' };

beforeEach(async () => {
  db = openDb(':memory:');
  tick = 0;
  app = createApp(db, { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
});

describe('POST /incidents/:id/postmortem', () => {
  it.each(['SEV1', 'SEV2'])('creates a draft for a resolved %s', async (sev) => {
    const id = await mkIncident(sev, true);
    const res = await send('POST', `/incidents/${id}/postmortem`);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      incident_id: id, state: 'draft', summary: '', impact: '', root_cause: '', published_at: null,
    });
  });

  it('drafts the timeline from notes, escalations and the incident itself, in order', async () => {
    const id = await mkIncident('SEV1', true);
    const inc = (await (await send('GET', `/incidents/${id}`)).json()) as { created_at: string; resolved_at: string };
    const mid = new Date((Date.parse(inc.created_at) + Date.parse(inc.resolved_at)) / 2);
    addTimelineEntry(db, id, 'note', 'looking', undefined, new Date(mid.getTime() + 1));
    addEscalation(db, id, { from_name: 'Ann', to_name: 'Bob', to_email: 'b@x.io' }, mid);
    addTimelineEntry(db, id, 'escalation', 'Escalated from Ann to Bob after 5 minutes', undefined, mid);
    const pm = (await (await send('POST', `/incidents/${id}/postmortem`)).json()) as {
      timeline: { at: string; kind: string; text: string }[];
    };
    expect(pm.timeline.map((e) => [e.kind, e.text])).toEqual([
      ['status_change', 'Incident created (triggered)'],
      ['status_change', 'Incident acknowledged'],
      ['escalation', 'Escalated from Ann to Bob'],
      ['note', 'looking'],
      ['status_change', 'Incident resolved'],
    ]);
  });

  it('409 for unresolved, SEV3, SEV4 and duplicate', async () => {
    expect((await send('POST', `/incidents/${await mkIncident('SEV1', false)}/postmortem`)).status).toBe(409);
    expect((await send('POST', `/incidents/${await mkIncident('SEV3', true)}/postmortem`)).status).toBe(409);
    expect((await send('POST', `/incidents/${await mkIncident('SEV4', true)}/postmortem`)).status).toBe(409);
    const id = await mkIncident('SEV2', true);
    expect((await send('POST', `/incidents/${id}/postmortem`)).status).toBe(201);
    expect((await send('POST', `/incidents/${id}/postmortem`)).status).toBe(409);
  });

  it('404 for unknown and non-numeric ids', async () => {
    { const r = await send('POST', '/incidents/99/postmortem'); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'incident 99 not found' }); }
    { const r = await send('POST', '/incidents/abc/postmortem'); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'incident abc not found' }); }
  });
});

describe('GET postmortem', () => {
  it('404 when none, 200 after create, by incident and by id', async () => {
    const id = await mkIncident('SEV1', true);
    { const r = await send('GET', `/incidents/${id}/postmortem`); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: `postmortem for incident ${id} not found` }); }
    { const r = await send('GET', '/incidents/99/postmortem'); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'incident 99 not found' }); }
    const created = (await (await send('POST', `/incidents/${id}/postmortem`)).json()) as { id: number };
    const byIncident = await send('GET', `/incidents/${id}/postmortem`);
    expect(byIncident.status).toBe(200);
    const { open_action_items: openCount, ...byId } = (await (await send('GET', `/postmortems/${created.id}`)).json()) as { open_action_items: number };
    expect(openCount).toBe(0);
    expect(byId).toEqual(await byIncident.json());
    expect(((await (await send('GET', `/incidents/${id}/postmortem`)).json()) as { action_items: unknown[] }).action_items).toEqual([]);
    { const r = await send('GET', '/postmortems/99'); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'postmortem 99 not found' }); }
    { const r = await send('GET', '/postmortems/abc'); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'postmortem abc not found' }); }
  });
});

describe('GET /incidents/:id/postmortem action items', () => {
  it('lists the same action items, in the same order, as GET /postmortems/:id', async () => {
    const id = await mkIncident('SEV1', true);
    const pm = ((await (await send('POST', `/incidents/${id}/postmortem`)).json()) as { id: number }).id;
    for (const title of ['first', 'second']) {
      expect((await send('POST', `/postmortems/${pm}/action-items`, { title, owner_email: 'ann@example.io', due_date: '2026-07-01' })).status).toBe(201);
    }
    const byIncident = (await (await send('GET', `/incidents/${id}/postmortem`)).json()) as { action_items: { title: string }[] };
    const byId = (await (await send('GET', `/postmortems/${pm}`)).json()) as { action_items: unknown[] };
    expect(byIncident.action_items).toHaveLength(2);
    expect(byIncident.action_items).toEqual(byId.action_items);
  });
});

describe('PATCH /postmortems/:id', () => {
  let pmId: number;
  beforeEach(async () => {
    const id = await mkIncident('SEV1', true);
    pmId = ((await (await send('POST', `/incidents/${id}/postmortem`)).json()) as { id: number }).id;
  });

  it('updates some fields, keeps others, and bumps updated_at', async () => {
    const before = (await (await send('GET', `/postmortems/${pmId}`)).json()) as { updated_at: string; timeline: unknown[] };
    const res = await send('PATCH', `/postmortems/${pmId}`, { summary: 'S', root_cause: 'R' });
    expect(res.status).toBe(200);
    const after = (await res.json()) as { summary: string; impact: string; root_cause: string; updated_at: string; timeline: unknown[]; state: string };
    expect(after).toMatchObject({ summary: 'S', impact: '', root_cause: 'R', state: 'draft' });
    expect(after.timeline).toEqual(before.timeline);
    expect(after.updated_at).not.toBe(before.updated_at);
    expect(Date.parse(after.updated_at)).toBeGreaterThan(Date.parse(before.updated_at));
  });

  it('replaces the timeline in the given order', async () => {
    const tl = [valid, { ...valid, at: '2025-12-31T00:00:00.000Z', text: 'earlier' }];
    const res = await send('PATCH', `/postmortems/${pmId}`, { timeline: tl });
    expect(((await res.json()) as { timeline: unknown }).timeline).toEqual(tl);
  });

  it('works while in_review', async () => {
    db.prepare("UPDATE postmortems SET state = 'in_review' WHERE id = ?").run(pmId);
    expect((await send('PATCH', `/postmortems/${pmId}`, { impact: 'I' })).status).toBe(200);
  });

  it.each([
    ['bad kind', { timeline: [{ ...valid, kind: 'other' }] }],
    ['bad at', { timeline: [{ ...valid, at: 'yesterday' }] }],
    ['empty text', { timeline: [{ ...valid, text: ' ' }] }],
    ['unknown key', { state: 'published' }],
    ['empty body', {}],
    ['non-string summary', { summary: 3 }],
    ['empty summary', { summary: '' }],
    ['whitespace-only summary', { summary: '  \n\t ' }],
  ])('400 for %s', async (_n, body) => {
    expect((await send('PATCH', `/postmortems/${pmId}`, body)).status).toBe(400);
  });

  it('trims the summary before saving', async () => {
    const res = await send('PATCH', `/postmortems/${pmId}`, { summary: '  padded  ' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { summary: string }).summary).toBe('padded');
    const got = (await (await send('GET', `/postmortems/${pmId}`)).json()) as { summary: string };
    expect(got.summary).toBe('padded');
  });

  it('leaves summary and updated_at unchanged when an empty summary is rejected', async () => {
    await send('PATCH', `/postmortems/${pmId}`, { summary: 'keep' });
    const before = (await (await send('GET', `/postmortems/${pmId}`)).json()) as { summary: string; updated_at: string };
    expect((await send('PATCH', `/postmortems/${pmId}`, { summary: '   ' })).status).toBe(400);
    const after = (await (await send('GET', `/postmortems/${pmId}`)).json()) as { summary: string; updated_at: string };
    expect(after.summary).toBe('keep');
    expect(after.updated_at).toBe(before.updated_at);
  });

  it('accepts a summary of exactly 10000 characters', async () => {
    const summary = 'a'.repeat(10000);
    const res = await send('PATCH', `/postmortems/${pmId}`, { summary });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { summary: string }).summary).toBe(summary);
  });

  it('400 naming summary and the limit for 10001 characters, leaving it unchanged', async () => {
    await send('PATCH', `/postmortems/${pmId}`, { summary: 'keep' });
    const res = await send('PATCH', `/postmortems/${pmId}`, { summary: 'a'.repeat(10001) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['summary']);
    expect(body.issues[0]?.message).toContain('10000');
    expect(((await (await send('GET', `/postmortems/${pmId}`)).json()) as { summary: string }).summary).toBe('keep');
  });

  it('409 for an oversized summary on a published postmortem', async () => {
    db.prepare("UPDATE postmortems SET state = 'published' WHERE id = ?").run(pmId);
    expect((await send('PATCH', `/postmortems/${pmId}`, { summary: 'a'.repeat(10001) })).status).toBe(409);
  });

  describe.each(['impact', 'root_cause'])('%s length cap', (field) => {
    it('accepts exactly 10000 characters, stored verbatim', async () => {
      const value = ' a'.repeat(5000);
      const res = await send('PATCH', `/postmortems/${pmId}`, { [field]: value });
      expect(res.status).toBe(200);
      expect(((await res.json()) as Record<string, string>)[field]).toBe(value);
    });

    it('400 naming the field and the limit for 10001 characters, leaving it unchanged', async () => {
      await send('PATCH', `/postmortems/${pmId}`, { [field]: 'keep' });
      const res = await send('PATCH', `/postmortems/${pmId}`, { [field]: 'a'.repeat(10001) });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: unknown[]; message: string }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]?.path).toEqual([field]);
      expect(body.issues[0]?.message).toContain('10000');
      expect(((await (await send('GET', `/postmortems/${pmId}`)).json()) as Record<string, string>)[field]).toBe('keep');
    });

    it('rejects the whole request, leaving summary unchanged', async () => {
      await send('PATCH', `/postmortems/${pmId}`, { summary: 'keep' });
      const res = await send('PATCH', `/postmortems/${pmId}`, { summary: 'new', [field]: 'a'.repeat(10001) });
      expect(res.status).toBe(400);
      expect(((await (await send('GET', `/postmortems/${pmId}`)).json()) as { summary: string }).summary).toBe('keep');
    });

    it('409 when published', async () => {
      db.prepare("UPDATE postmortems SET state = 'published' WHERE id = ?").run(pmId);
      expect((await send('PATCH', `/postmortems/${pmId}`, { [field]: 'a'.repeat(10001) })).status).toBe(409);
    });
  });

  it('404 for unknown id, 409 when published', async () => {
    { const r = await send('PATCH', '/postmortems/99', { summary: 'x' }); expect(r.status).toBe(404); expect(await r.json()).toEqual({ error: 'postmortem 99 not found' }); }
    db.prepare("UPDATE postmortems SET state = 'published' WHERE id = ?").run(pmId);
    expect((await send('PATCH', `/postmortems/${pmId}`, { summary: 'x' })).status).toBe(409);
  });
});

describe('postmortems table constraints', () => {
  it('enforces UNIQUE incident_id and the state CHECK', async () => {
    const id = await mkIncident('SEV1', true);
    const ins = (state: string) =>
      db
        .prepare("INSERT INTO postmortems (incident_id, state, created_at, updated_at) VALUES (?, ?, 'n', 'n')")
        .run(id, state);
    expect(() => ins('bogus')).toThrow();
    ins('draft');
    expect(() => ins('draft')).toThrow();
  });
});
