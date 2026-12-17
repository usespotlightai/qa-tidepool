import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addTimelineEntry } from '../src/timeline.js';
import { addEscalation } from '../src/escalations.js';
import { addPublicUpdate } from '../src/public-updates.js';
import { indentBlock, oneLine, renderIncidentMarkdown, type IncidentExport } from '../src/domain/incident-export.js';

const FIXED = new Date('2030-05-06T07:08:09.000Z');
let app: Hono;
let db: Db;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

const mkIncident = async (title = 'db down', resolved = false): Promise<number> => {
  const id = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: 1, title, severity: 'SEV1' }))).id;
  if (resolved) {
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
  }
  return id;
};

const mkPostmortem = async (id: number): Promise<number> =>
  (await json<{ id: number }>(await send('POST', `/incidents/${id}/postmortem`))).id;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => FIXED });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
});

describe('GET /incidents/:id/export json', () => {
  it('exports an incident without a postmortem', async () => {
    const id = await mkIncident();
    const res = await send('GET', `/incidents/${id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await json<IncidentExport>(res);
    expect(body.version).toBe(1);
    expect(body.exported_at).toBe(FIXED.toISOString());
    expect(body.postmortem).toBeNull();
    expect(body.action_items).toEqual([]);
    // Tags and watchers are top-level export fields, not part of `incident`.
    expect(body.tags).toEqual([]);
    expect(body.watchers).toEqual([]);
    expect(body.incident).not.toHaveProperty('watchers');
    const { service_name: _name, tags: _tags, watchers: _watchers, escalationCount: _count, postmortem_id: _pm, ...got } = await json<Record<string, unknown>>(await send('GET', `/incidents/${id}`));
    expect(body.incident).toEqual(got);
    expect(body.timeline).toEqual(await json(await send('GET', `/incidents/${id}/timeline`)));
  });

  it('exports tags sorted', async () => {
    const id = await mkIncident();
    await send('PUT', `/incidents/${id}/tags`, { tags: ['web', 'db', 'vendor:stripe'] });
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.tags).toEqual(['db', 'vendor:stripe', 'web']);
    const text = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(text).toContain('- Tags: db, vendor:stripe, web');
  });

  it('exports watchers sorted case-insensitively', async () => {
    const id = await mkIncident();
    await send('PUT', `/incidents/${id}/watchers`, { watchers: ['c@x.io', 'A@x.io', 'b@x.io'] });
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.watchers).toEqual(['A@x.io', 'b@x.io', 'c@x.io']);
    const text = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(text).toContain('- Watchers: A@x.io, b@x.io, c@x.io');
  });

  it('exports empty watchers as a dash', async () => {
    const id = await mkIncident();
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.watchers).toEqual([]);
    const text = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(text).toContain('- Watchers: —');
  });

  it('logs the watchers count', async () => {
    const id = await mkIncident();
    await send('PUT', `/incidents/${id}/watchers`, { watchers: ['a@x.io', 'b@x.io'] });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', `/incidents/${id}/export`);
    const line = spy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('incident.exported'));
    spy.mockRestore();
    expect(line).toMatch(/ watchers=2 /);
  });

  it('?format=json is identical to no param', async () => {
    const id = await mkIncident();
    const a = await json(await send('GET', `/incidents/${id}/export`));
    const b = await json(await send('GET', `/incidents/${id}/export?format=json`));
    expect(b).toEqual(a);
  });

  it('includes the postmortem without action_items, and items ordered by id', async () => {
    const id = await mkIncident('x', true);
    const pm = await mkPostmortem(id);
    // Later due date first: the order must still be by id.
    await send('POST', `/postmortems/${pm}/action-items`, { title: 'late', owner_email: 'a@b.io', due_date: '2031-01-01' });
    await send('POST', `/postmortems/${pm}/action-items`, { title: 'early', owner_email: 'a@b.io', due_date: '2030-01-01' });
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    const { action_items: _items, ...bare } = await json<Record<string, unknown>>(await send('GET', `/incidents/${id}/postmortem`));
    expect(body.postmortem).toEqual(bare);
    expect(body.postmortem).not.toHaveProperty('action_items');
    expect(body.action_items.map((a) => a.title)).toEqual(['late', 'early']);
    expect(body.action_items[0]?.id).toBeLessThan(body.action_items[1]?.id ?? 0);
  });

  it('lists timeline entries in id order', async () => {
    const id = await mkIncident();
    addTimelineEntry(db, id, 'note', 'later-time first', undefined, new Date('2031-01-01T00:00:00Z'));
    addTimelineEntry(db, id, 'note', 'earlier-time second', undefined, new Date('2020-01-01T00:00:00Z'));
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    const ids = body.timeline.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
    expect(body.timeline.map((e) => e.body).slice(-2)).toEqual(['later-time first', 'earlier-time second']);
  });
});

describe('GET /incidents/:id/export markdown', () => {
  const md = async (id: number) => {
    const res = await send('GET', `/incidents/${id}/export?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    return res.text();
  };

  it('renders empty states without a postmortem', async () => {
    const id = await mkIncident('db down');
    const text = await md(id);
    expect(text).toContain(`# Incident ${id}: db down`);
    expect(text).toContain('- Service: checkout (#1)');
    expect(text.indexOf('## Timeline')).toBeLessThan(text.indexOf('## Postmortem'));
    expect(text.indexOf('## Postmortem')).toBeLessThan(text.indexOf('## Action items'));
    expect(text).toContain('_No postmortem._');
    expect(text).toContain('_None._');
  });

  it('renders postmortem and checklist', async () => {
    const id = await mkIncident('x', true);
    await send('POST', `/incidents/${id}/timeline`, { body: 'looking', author: 'ana' });
    const pm = await mkPostmortem(id);
    await send('PATCH', `/postmortems/${pm}`, { summary: 'sum', impact: 'imp', root_cause: 'rc' });
    const open = await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title: 'open one', owner_email: 'a@b.io', due_date: '2030-02-03' }));
    const done = await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title: 'done one', owner_email: 'c@d.io', due_date: '2030-03-04' }));
    await send('PATCH', `/action-items/${done.id}`, { status: 'done' });
    expect(open.id).toBeLessThan(done.id);
    const text = await md(id);
    expect(text).toContain('[note] looking (ana)');
    expect(text).toContain('- State: draft');
    expect(text).toContain('- Summary: sum');
    expect(text).toContain('- Root cause: rc');
    expect(text).toContain('- [ ] open one (owner: a@b.io, due: 2030-02-03)');
    expect(text).toContain('- [x] done one (owner: c@d.io, due: 2030-03-04)');
    expect(text).not.toContain('_No postmortem._');
  });

  it('cannot be broken out of by newlines in a title or note', async () => {
    const id = await mkIncident('t\n## Pwned\r\n# Also');
    await send('POST', `/incidents/${id}/timeline`, { body: 'n\n# H\n- fake\n\n## Action items', author: 'a\n# x' });
    const lines = (await md(id)).split('\n');
    expect(lines.filter((l) => l.startsWith('# '))).toHaveLength(1);
    for (const h of ['## Timeline', '## Postmortem', '## Action items']) {
      expect(lines.filter((l) => l === h)).toHaveLength(1);
    }
    expect(lines.filter((l) => /^## Pwned/.test(l))).toEqual([]);
    expect(lines.filter((l) => /^(- fake|# H)/.test(l))).toEqual([]);
  });
});

describe('GET /incidents/:id/export errors', () => {
  it.each(['9999', 'abc'])('404 names incident %s', async (id) => {
    const res = await send('GET', `/incidents/${id}/export`);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: `incident ${id} not found` });
  });

  it('404 wins over a bad format', async () => {
    expect((await send('GET', '/incidents/9999/export?format=xml')).status).toBe(404);
  });

  it.each(['xml', '', 'JSON'])('400 naming format for %j', async (f) => {
    const id = await mkIncident();
    const res = await send('GET', `/incidents/${id}/export?format=${f}`);
    expect(res.status).toBe(400);
    const body = await json<{ issues: { path: unknown[] }[] }>(res);
    expect(body.issues[0]?.path).toEqual(['format']);
  });

  it('400 on a repeated format', async () => {
    const id = await mkIncident();
    expect((await send('GET', `/incidents/${id}/export?format=json&format=md`)).status).toBe(400);
  });
});

describe('domain helpers', () => {
  it('oneLine collapses line breaks', () => {
    expect(oneLine('a\nb\r\nc\u2028d')).toBe('a b c d');
  });
  it('indentBlock indents continuation lines', () => {
    expect(indentBlock('a\n# b\n\n- c')).toBe('a\n  # b\n\n  - c');
  });
  it('renders a missing service id', () => {
    const data: IncidentExport = {
      version: 1,
      exported_at: 'x',
      tags: [],
      watchers: [],
      incident: { id: 1, service_id: 7, title: 't', severity: 'SEV3', status: 'triggered', created_at: 'c', acknowledged_at: null, resolved_at: null, responder: null, resolved_by: null, acknowledged_by: null, owner_name: null, owner_email: null },
      timeline: [],
      public_updates: [],
      escalations: [],
      postmortem: null,
      action_items: [],
    };
    const text = renderIncidentMarkdown(data, null);
    expect(text).toContain('- Service: #7');
    expect(text).toContain('- Owner: —');
    expect(text).toContain('- Tags: —');
    expect(text).toContain('- Watchers: —');
    expect(text).toContain('_No entries._');
  });
});

describe('GET /incidents/:id/export Cache-Control', () => {
  it('is no-store on a 200 json', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a 200 md', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a 404', async () => {
    const res = await app.request('/incidents/9999/export');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a bad format 400', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export?format=bogus`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /incidents/:id/export nosniff', () => {
  it('sends nosniff on a 200 json', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 200 md', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 404', async () => {
    const res = await app.request('/incidents/9999/export');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a bad format 400', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}/export?format=bogus`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('does not leak onto GET /incidents/:id', async () => {
    const id = await mkIncident();
    const res = await app.request(`/incidents/${id}`);
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});

describe('GET /incidents/:id/export duration log', () => {
  const exportedLines = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('incident.exported'));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['json', 'md'])('logs one incident.exported line ending in ms=<n> for format=%s', async (format) => {
    const id = await mkIncident();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await send('GET', `/incidents/${id}/export?format=${format}`);
    expect(res.status).toBe(200);
    const lines = exportedLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ ms=\d+$/);
  });

  it('logs no incident.exported line on 404 or bad format', async () => {
    const id = await mkIncident();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await send('GET', '/incidents/9999/export')).status).toBe(404);
    expect((await send('GET', `/incidents/${id}/export?format=pdf`)).status).toBe(400);
    expect(exportedLines(spy)).toHaveLength(0);
  });
});

describe('export public updates', () => {
  const addUpd = (id: number, message: string, at: string, status = 'investigating') =>
    addPublicUpdate(db, id, status as 'investigating', message, new Date(at));

  it('lists the incident public updates oldest first, not other incidents', async () => {
    const id = await mkIncident();
    const other = await mkIncident('other');
    addUpd(id, 'second', '2030-01-02T00:00:00.000Z', 'identified');
    addUpd(id, 'first', '2030-01-01T00:00:00.000Z');
    addUpd(id, 'third', '2030-01-03T00:00:00.000Z', 'resolved');
    addUpd(other, 'elsewhere', '2030-01-01T00:00:00.000Z');
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.public_updates.map((u) => u.message)).toEqual(['first', 'second', 'third']);
    expect(body.public_updates[0]).toMatchObject({ incident_id: id, status: 'investigating' });
  });

  it('is [] without updates and the markdown says so', async () => {
    const id = await mkIncident();
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.public_updates).toEqual([]);
    const md = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(md).toMatch(/## Public updates\n\n_No entries\._\n/);
  });

  it('renders markdown after the timeline and keeps messages inside their bullet', async () => {
    const id = await mkIncident();
    addUpd(id, 'line one\n## Pwned\n- fake', '2030-01-01T00:00:00.000Z', 'monitoring');
    const md = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(md.indexOf('## Timeline')).toBeLessThan(md.indexOf('## Public updates'));
    expect(md.indexOf('## Public updates')).toBeLessThan(md.indexOf('## Postmortem'));
    expect(md).toContain('- 2030-01-01T00:00:00.000Z [monitoring] line one\n  ## Pwned\n  - fake');
    expect(md).not.toMatch(/^## Pwned/m);
  });

  it('logs the public update count', async () => {
    const id = await mkIncident();
    addUpd(id, 'a', '2030-01-01T00:00:00.000Z');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', `/incidents/${id}/export`);
    const line = spy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('incident.exported'));
    spy.mockRestore();
    expect(line).toMatch(/ public_updates=1 /);
  });
});

describe('GET /incidents/:id/export Content-Disposition', () => {
  it.each([
    ['', 'json'],
    ['?format=json', 'json'],
    ['?format=md', 'md'],
  ])('sends an attachment filename for %s', async (qs, ext) => {
    const id = await mkIncident();
    const res = await send('GET', `/incidents/${id}/export${qs}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="incident-${id}.${ext}"`);
  });

  it('sends none on 404 or 400', async () => {
    const id = await mkIncident();
    for (const path of ['/incidents/9999/export', `/incidents/${id}/export?format=xml`, `/incidents/${id}/export?format=md&format=md`]) {
      expect((await send('GET', path)).headers.get('content-disposition')).toBeNull();
    }
  });
});

describe('export escalations', () => {
  const addEsc = (id: number, from: string, to: string, at: string) =>
    addEscalation(db, id, { from_name: from, to_name: to, to_email: `${to.toLowerCase().replace(/\W+/g, '')}@x.io` }, new Date(at));

  it('is [] without escalations and the markdown says so', async () => {
    const id = await mkIncident();
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.escalations).toEqual([]);
    const md = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(md).toMatch(/## Escalations\n\n_No entries\._\n/);
  });

  it('lists this incident escalations by id, including created_at ties, not other incidents', async () => {
    const id = await mkIncident();
    const other = await mkIncident('other');
    addEsc(id, 'Ann', 'Bob', '2030-01-01T00:00:00.000Z');
    addEsc(id, 'Bob', 'Cy', '2030-01-01T00:00:00.000Z');
    addEsc(other, 'X', 'Y', '2030-01-01T00:00:00.000Z');
    const body = await json<IncidentExport>(await send('GET', `/incidents/${id}/export`));
    expect(body.escalations.map((e) => e.to_name)).toEqual(['Bob', 'Cy']);
    expect(body.escalations[0]).toMatchObject({ incident_id: id, from_name: 'Ann', to_email: 'bob@x.io', created_at: '2030-01-01T00:00:00.000Z' });
  });

  it('renders markdown between public updates and postmortem, one line per escalation', async () => {
    const id = await mkIncident();
    addEsc(id, 'Ann\n## Pwned', 'Bob', '2030-01-01T00:00:00.000Z');
    const md = await (await send('GET', `/incidents/${id}/export?format=md`)).text();
    expect(md.indexOf('## Public updates')).toBeLessThan(md.indexOf('## Escalations'));
    expect(md.indexOf('## Escalations')).toBeLessThan(md.indexOf('## Postmortem'));
    expect(md).toContain('- 2030-01-01T00:00:00.000Z Ann ## Pwned → Bob <bob@x.io>');
    expect(md).not.toMatch(/^## Pwned/m);
  });

  it('logs the escalation count', async () => {
    const id = await mkIncident();
    addEsc(id, 'Ann', 'Bob', '2030-01-01T00:00:00.000Z');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', `/incidents/${id}/export`);
    const line = spy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('incident.exported'));
    spy.mockRestore();
    expect(line).toMatch(/ escalations=1 /);
  });
});
