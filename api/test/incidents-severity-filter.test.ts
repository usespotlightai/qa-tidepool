import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async (severity: string, extra: Record<string, unknown> = {}): Promise<number> => {
  const res = await send('POST', '/incidents', { service_id: serviceId, title: 'x', severity, responder: 'sam', force_severity: true, ...extra });
  return ((await res.json()) as { id: number }).id;
};

const list = async (qs: string): Promise<{ id: number; severity: string }[]> => {
  const res = await send('GET', `/incidents${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { id: number; severity: string }[];
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await s.json()) as { id: number }).id;
});

describe('GET /incidents?severity= (repeatable)', () => {
  it('returns the union of several severities', async () => {
    const a = await create('SEV1');
    const b = await create('SEV2');
    await create('SEV3');
    const rows = await list('?severity=SEV1&severity=SEV2');
    expect(rows.map((r) => r.id).sort()).toEqual([a, b].sort());
  });

  it('keeps a lone value behaving as before', async () => {
    await create('SEV1');
    const b = await create('SEV2');
    expect((await list('?severity=SEV2')).map((r) => r.id)).toEqual([b]);
  });

  it('accepts duplicate values', async () => {
    const a = await create('SEV1');
    await create('SEV2');
    expect((await list('?severity=SEV1&severity=SEV1')).map((r) => r.id)).toEqual([a]);
  });

  it('returns 400 naming severity when any value is invalid', async () => {
    const res = await send('GET', '/incidents?severity=SEV1&severity=SEV9');
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('severity');
    expect((await send('GET', '/incidents?severity=sev1')).status).toBe(400);
  });

  it('returns 400 for a blank value', async () => {
    expect((await send('GET', '/incidents?severity=')).status).toBe(400);
    expect((await send('GET', '/incidents?severity=SEV1&severity=')).status).toBe(400);
  });

  it('ANDs with status and tag', async () => {
    const a = await create('SEV1');
    const b = await create('SEV2');
    const c = await create('SEV3');
    await send('PUT', `/incidents/${a}/tags`, { tags: ['db'] });
    await send('PUT', `/incidents/${b}/tags`, { tags: ['db'] });
    await send('PUT', `/incidents/${c}/tags`, { tags: ['db'] });
    await send('POST', `/incidents/${b}/acknowledge`);
    expect((await list('?severity=SEV1&severity=SEV2&tag=db&status=triggered')).map((r) => r.id)).toEqual([a]);
    expect((await list('?severity=SEV1&severity=SEV2&tag=db')).map((r) => r.id).sort()).toEqual([a, b].sort());
  });

  it('pages across several severities without gaps or duplicates', async () => {
    const ids: number[] = [];
    for (const s of ['SEV1', 'SEV3', 'SEV2', 'SEV1', 'SEV4', 'SEV2', 'SEV1']) ids.push(await create(s));
    const expected = ids.filter((_, i) => i !== 1 && i !== 4);
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `?severity=SEV1&severity=SEV2&paged=true&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await send('GET', `/incidents${q}`);
      expect(res.status).toBe(200);
      const page = (await res.json()) as { items: { id: number }[]; next_cursor: string | null };
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor;
      pages++;
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(seen.sort((x, y) => x - y)).toEqual(expected);
  });
});
