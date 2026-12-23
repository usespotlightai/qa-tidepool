import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { burstsBySource } from '../src/incident-tags.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

type Inc = IncidentRow & { tags: string[] };

let app: Hono;
let db: Db;
let id: number;

const send = (method: string, path: string, body?: unknown, raw?: string) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });

const put = (tags: unknown, target: string | number = id) => send('PUT', `/incidents/${target}/tags`, { tags });

const notes = (): string[] =>
  (
    db.prepare("SELECT body FROM incident_timeline WHERE incident_id = ? AND body LIKE 'tags:%' ORDER BY id").all(id) as {
      body: string;
    }[]
  ).map((r) => r.body);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-01-01T00:00:00Z') });
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const serviceId = ((await s.json()) as { id: number }).id;
  const i = await send('POST', '/incidents', { service_id: serviceId, title: 'x', severity: 'SEV2', responder: 'sam' });
  id = ((await i.json()) as IncidentRow).id;
});

describe('PUT /incidents/:id/tags', () => {
  it('sets, sorts, replaces and clears', async () => {
    let res = await put(['vendor:stripe', 'db']);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Inc).tags).toEqual(['db', 'vendor:stripe']);
    res = await put(['web']);
    expect(((await res.json()) as Inc).tags).toEqual(['web']);
    res = await put([]);
    expect(((await res.json()) as Inc).tags).toEqual([]);
    expect(notes()).toEqual(['tags: db, vendor:stripe', 'tags: web', 'tags: ']);
  });

  it('collapses duplicates and trims', async () => {
    const res = await put([' db ', 'db', 'a']);
    expect(((await res.json()) as Inc).tags).toEqual(['a', 'db']);
  });

  it.each([
    ['uppercase', ['DB']],
    ['empty after trim', ['  ']],
    ['41 chars', ['a'.repeat(41)]],
    ['bad char', ['a b']],
    ['11 distinct', Array.from({ length: 11 }, (_, n) => `t${n}`)],
    ['not an array', 'db'],
    ['non-string', [1]],
  ])('rejects %s', async (_n, tags) => {
    const res = await put(tags);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.every((i) => i.path[0] === 'tags')).toBe(true);
    expect(notes()).toEqual([]);
  });

  it('accepts 10 and 12 entries that collapse to 10, and 40 chars', async () => {
    const ten = Array.from({ length: 10 }, (_, n) => `t${n}`);
    expect((await put(ten)).status).toBe(200);
    expect((await put([...ten, 't0', 't1'])).status).toBe(200);
    expect((await put(['a'.repeat(40)])).status).toBe(200);
  });

  it('400 for missing key, extra key and non-JSON', async () => {
    for (const res of [
      await send('PUT', `/incidents/${id}/tags`, {}),
      await send('PUT', `/incidents/${id}/tags`, { tags: [], x: 1 }),
      await send('PUT', `/incidents/${id}/tags`, undefined, '{'),
    ]) {
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    }
    const missing = await send('PUT', `/incidents/${id}/tags`, {});
    expect(JSON.stringify(await missing.json())).toContain('tags');
  });

  it('404s on unknown or non-numeric ids', async () => {
    expect((await put(['a'], 9999)).status).toBe(404);
    expect((await put(['a'], 'abc')).status).toBe(404);
  });

  it('adds a note only when the set changes', async () => {
    await put(['b', 'a']);
    await put(['a', 'b']);
    await put(['b', 'a', 'a']);
    expect(notes()).toEqual(['tags: a, b']);
  });

  it('shows sorted tags on get, list and other routes', async () => {
    await put(['b', 'a']);
    expect(((await (await send('GET', `/incidents/${id}`)).json()) as Inc).tags).toEqual(['a', 'b']);
    const list = (await (await send('GET', '/incidents')).json()) as Inc[];
    expect(list[0]?.tags).toEqual(['a', 'b']);
    const ack = (await (await send('POST', `/incidents/${id}/acknowledge`)).json()) as Inc;
    expect(ack.tags).toEqual(['a', 'b']);
  });

  it('shows [] when none', async () => {
    expect(((await (await send('GET', `/incidents/${id}`)).json()) as Inc).tags).toEqual([]);
    expect(((await (await send('GET', '/incidents')).json()) as Inc[])[0]?.tags).toEqual([]);
  });

  it('cascades on incident delete', async () => {
    await put(['a']);
    db.prepare('DELETE FROM incident_timeline WHERE incident_id = ?').run(id);
    db.prepare('DELETE FROM incidents WHERE id = ?').run(id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM incident_tags').get()).toEqual({ n: 0 });
  });
});

describe('GET /incidents?tag=', () => {
  const mk = async (title: string, tags: string[], extra: Record<string, unknown> = {}) => {
    const r = await send('POST', '/incidents', { service_id: 1, title, severity: 'SEV2', assignee: 'sam', ...extra });
    const n = ((await r.json()) as IncidentRow).id;
    if (tags.length > 0) await put(tags, n);
    return n;
  };
  const list = async (qs: string) => {
    const res = await send('GET', `/incidents?${qs}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as Inc[]).map((i) => i.id).sort((a, b) => a - b);
  };

  it('filters by one tag, AND over several, repeated or single', async () => {
    const a = await mk('a', ['db', 'vendor:stripe']);
    const b = await mk('b', ['db']);
    await mk('none', []);
    expect(await list('tag=db')).toEqual([a, b]);
    expect(await list('tag=db&tag=vendor:stripe')).toEqual([a]);
    expect(await list('tag=db&tag=db')).toEqual([a, b]);
    expect(await list('tag=db&tag=nope')).toEqual([]);
  });

  it('gives [] for unknown, uppercase and blank tags; trims whitespace', async () => {
    const a = await mk('a', ['db']);
    expect(await list('tag=nope')).toEqual([]);
    expect(await list('tag=DB')).toEqual([]);
    expect(await list('tag=')).toEqual([]);
    expect(await list('tag=%20db')).toEqual([a]);
  });

  it('combines with other filters and keeps the full tag list', async () => {
    const a = await mk('a', ['db', 'x'], { severity: 'SEV1' });
    await mk('b', ['db'], { severity: 'SEV3' });
    expect(await list('tag=db&severity=SEV1')).toEqual([a]);
    expect(await list('tag=db&status=resolved')).toEqual([]);
    const res = await send('GET', '/incidents?tag=db&severity=SEV1');
    expect(((await res.json()) as Inc[])[0]?.tags).toEqual(['db', 'x']);
  });
});

describe('PATCH /incidents/:id/tags', () => {
  const patch = (body: unknown, target: string | number = id) => send('PATCH', `/incidents/${target}/tags`, body);

  it('adds and removes, keeping the other tags', async () => {
    await put(['a', 'b', 'c']);
    const res = await patch({ add: ['d', 'a'], remove: ['b'] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Inc).tags).toEqual(['a', 'c', 'd']);
    expect(notes()).toEqual(['tags: a, b, c', 'tags: a, c, d']);
  });

  it('is a silent no-op for a present add and an absent remove', async () => {
    await put(['a']);
    const res = await patch({ add: ['a'], remove: ['z'] });
    expect(((await res.json()) as Inc).tags).toEqual(['a']);
    expect(notes()).toEqual(['tags: a']);
  });

  it('applies the limit to the result', async () => {
    const ten = Array.from({ length: 10 }, (_, n) => `t${n}`);
    await put(ten);
    let res = await patch({ add: ['extra'] });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('at most 10 tags');
    expect(((await (await send('GET', `/incidents/${id}`)).json()) as Inc).tags).toHaveLength(10);
    res = await patch({ add: ['extra'], remove: ['t0'] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Inc).tags).toHaveLength(10);
  });

  it.each([
    [{ add: ['a'], remove: ['a'] }],
    [{}],
    [{ add: [] }],
    [{ add: ['a'], extra: 1 }],
    [{ add: ['A'] }],
  ])('rejects %j', async (body) => {
    expect((await patch(body)).status).toBe(400);
  });

  it('404s for an unknown incident', async () => {
    expect((await patch({ add: ['a'] }, 9999)).status).toBe(404);
  });

  it('keeps tags from two sequential patches', async () => {
    await patch({ add: ['a'] });
    const res = await patch({ add: ['b'] });
    expect(((await res.json()) as Inc).tags).toEqual(['a', 'b']);
  });
});

describe('POST /incidents with tags', () => {
  const create = (extra: Record<string, unknown>) =>
    send('POST', '/incidents', { service_id: 1, title: 'y', severity: 'SEV3', responder: 'sam', ...extra });
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM incidents').get() as { n: number }).n;
  const noteCount = (incident: number) =>
    (db.prepare("SELECT COUNT(*) AS n FROM incident_timeline WHERE incident_id = ? AND body LIKE 'tags:%'").get(incident) as {
      n: number;
    }).n;

  it('creates with normalized tags and returns them', async () => {
    const res = await create({ tags: [' vendor:stripe ', 'db', 'db'] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Inc;
    expect(body.tags).toEqual(['db', 'vendor:stripe']);
    expect(((await (await send('GET', `/incidents/${body.id}`)).json()) as Inc).tags).toEqual(['db', 'vendor:stripe']);
    expect(noteCount(body.id)).toBe(1);
  });

  it('omitted or empty tags give none and no note', async () => {
    for (const extra of [{}, { tags: [] }]) {
      const res = await create(extra);
      expect(res.status).toBe(201);
      const body = (await res.json()) as Inc;
      expect(body.tags).toEqual([]);
      expect(noteCount(body.id)).toBe(0);
    }
  });

  it.each([
    ['uppercase', ['DB']],
    ['empty', ['']],
    ['whitespace', ['  ']],
    ['too long', ['a'.repeat(41)]],
    ['bad character', ['a b']],
    ['eleven distinct', Array.from({ length: 11 }, (_, i) => `t${i}`)],
    ['non-array', 'db'],
    ['non-string element', [1]],
  ])('rejects %s tags without creating an incident', async (_name, tags) => {
    const before = count();
    const res = await create({ tags });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
    expect(body.issues.some((i) => i.path[0] === 'tags')).toBe(true);
    expect(count()).toBe(before);
  });

  it('accepts 10 distinct tags, and 11 entries that collapse to 10', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
    expect((await create({ tags: ten })).status).toBe(201);
    expect((await create({ tags: [...ten, 't0'] })).status).toBe(201);
  });

  it('keeps tags on a maintenance-capped incident', async () => {
    db.prepare(
      `INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (1, 'm', '2025-12-31T00:00:00Z', '2026-01-02T00:00:00Z', '2025-12-30T00:00:00Z', '2025-12-30T00:00:00Z')`,
    ).run();
    const res = await create({ severity: 'SEV1', tags: ['db'] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Inc & { severity_capped_from: string | null };
    expect(body.severity).toBe('SEV3');
    expect(body.tags).toEqual(['db']);
    const all = db.prepare('SELECT body FROM incident_timeline WHERE incident_id = ?').all(body.id) as { body: string }[];
    expect(all.some((r) => r.body.startsWith('Severity capped'))).toBe(true);
    expect(all.filter((r) => r.body === 'tags: db')).toHaveLength(1);
  });
});

describe('burstsBySource', () => {
  const tagMap = (n: number, tag: (i: number) => string) =>
    new Map(Array.from({ length: n }, (_, i) => [i + 1, [tag(i)]] as [number, string[]]));

  it('reports three incidents from one source with the latest time, whatever the row order', () => {
    const rows = [
      { id: 1, created_at: '2026-01-01T00:02:00.000Z' },
      { id: 2, created_at: '2026-01-01T00:03:00.000Z' },
      { id: 3, created_at: '2026-01-01T00:01:00.000Z' },
    ];
    expect(burstsBySource(rows, tagMap(3, () => 'source:x'))).toEqual(['source:x count=3 last=2026-01-01T00:03:00.000Z']);
  });

  it('reports nothing below three per source', () => {
    const rows = [1, 2, 3].map((n) => ({ id: n, created_at: `2026-01-01T00:0${n}:00.000Z` }));
    expect(burstsBySource(rows.slice(0, 2), tagMap(2, () => 'source:x'))).toEqual([]);
    expect(burstsBySource(rows, tagMap(3, (i) => `source:s${i}`))).toEqual([]);
  });

  it('GET /incidents answers 200 and logs the burst', async () => {
    for (let n = 0; n < 2; n++) {
      const r = await send('POST', '/incidents', { service_id: 1, title: 'y', severity: 'SEV2', responder: 'sam' });
      expect(r.status).toBe(201);
    }
    for (let n = 1; n <= 3; n++) expect((await put(['source:x'], n)).status).toBe(200);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await send('GET', '/incidents');
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(res.status).toBe(200);
    expect(lines.some((l) => /^incidents\.burst source:x count=3 last=\d{4}-/.test(l))).toBe(true);
  });
});
