import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

type Doc = { openapi: string; paths: Record<string, Record<string, unknown>> };
type RouteLike = { method: string; path: string };

const loadDoc = (): Doc => {
  const raw: unknown = parse(readFileSync(fileURLToPath(new URL('../openapi.yaml', import.meta.url)), 'utf8'));
  return raw as Doc;
};

/** `GET /services/:id` -> `get /services/{id}`; middleware (`ALL`) entries are skipped. */
export const routeKeys = (routes: readonly RouteLike[]): string[] => {
  const keys = new Set<string>();
  for (const r of routes) {
    const method = r.method.toLowerCase();
    if (!(METHODS as readonly string[]).includes(method)) continue;
    keys.add(`${method} ${r.path.replace(/:(\w+)(\{[^}]*\})?/g, '{$1}')}`);
  }
  return [...keys].sort();
};

export const documentedKeys = (doc: Doc): string[] =>
  Object.entries(doc.paths)
    .flatMap(([path, item]) => Object.keys(item).filter((m) => (METHODS as readonly string[]).includes(m)).map((m) => `${m} ${path}`))
    .sort();

/** `missing`: registered but undocumented. `extra`: documented but not registered. */
export function checkCoverage(routes: readonly RouteLike[], doc: Doc): { missing: string[]; extra: string[] } {
  const real = routeKeys(routes);
  const documented = documentedKeys(doc);
  return {
    missing: real.filter((k) => !documented.includes(k)),
    extra: documented.filter((k) => !real.includes(k)),
  };
}

/** `missing`: operations with no non-empty operationId. `duplicates`: operationId -> the operations sharing it. */
export function checkOperationIds(doc: Doc): { missing: string[]; duplicates: Record<string, string[]> } {
  const byId = new Map<string, string[]>();
  const missing: string[] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!(METHODS as readonly string[]).includes(method)) continue;
      const key = `${method} ${path}`;
      const id = (op as { operationId?: unknown } | null)?.operationId;
      if (typeof id !== 'string' || id === '') {
        missing.push(key);
        continue;
      }
      byId.set(id, [...(byId.get(id) ?? []), key]);
    }
  }
  const duplicates: Record<string, string[]> = {};
  for (const [id, keys] of byId) if (keys.length > 1) duplicates[id] = keys.sort();
  return { missing: missing.sort(), duplicates };
}

const app = createApp(openDb(':memory:'), { rateLimit: { max: 100, windowMs: 60_000 } });
const clone = (doc: Doc): Doc => structuredClone(doc);

describe('openapi.yaml', () => {
  it('documents exactly the registered routes', () => {
    expect(checkCoverage(app.routes, loadDoc())).toEqual({ missing: [], extra: [] });
  });

  it('documents the optional X-Tidepool-User header on acknowledge, resolve and reopen', () => {
    const doc = loadDoc() as unknown as { paths: Record<string, Record<string, { parameters: { $ref?: string }[]; responses: Record<string, unknown> }>>; components: { parameters: Record<string, { name: string; in: string; required: boolean }> } };
    expect(doc.components.parameters.XTidepoolUser).toMatchObject({ name: 'X-Tidepool-User', in: 'header', required: false });
    for (const op of ['acknowledge', 'resolve', 'reopen']) {
      const post = doc.paths[`/incidents/{id}/${op}`]!.post!;
      expect(post.parameters.map((p) => p.$ref)).toContain('#/components/parameters/XTidepoolUser');
      expect(post.responses['400']).toBeDefined();
    }
  });

  it('is a valid OpenAPI 3.1 document', async () => {
    const doc = loadDoc();
    expect(doc.openapi.startsWith('3.1')).toBe(true);
    const result = await new Validator().validate(doc as unknown as Record<string, unknown>);
    expect(result.errors).toBeFalsy();
    expect(result.valid).toBe(true);
  });

  it('reports a removed path as missing', () => {
    const doc = clone(loadDoc());
    delete doc.paths['/webhooks/{id}/ping'];
    expect(checkCoverage(app.routes, doc)).toEqual({ missing: ['post /webhooks/{id}/ping'], extra: [] });
  });

  it('reports a removed method as missing', () => {
    const doc = clone(loadDoc());
    delete doc.paths['/services/{id}']?.['delete'];
    expect(checkCoverage(app.routes, doc).missing).toEqual(['delete /services/{id}']);
  });

  it('reports a documented operation with no route as extra', () => {
    const doc = clone(loadDoc());
    doc.paths['/nope'] = { get: {} };
    expect(checkCoverage(app.routes, doc)).toEqual({ missing: [], extra: ['get /nope'] });
  });

  it('gives every operation a unique operationId', () => {
    expect(checkOperationIds(loadDoc())).toEqual({ missing: [], duplicates: {} });
  });

  it('reports operations that share an operationId', () => {
    const doc = clone(loadDoc());
    const ping = doc.paths['/webhooks/{id}/ping']!['post'] as { operationId: string };
    (doc.paths['/services/{id}']!['delete'] as { operationId: string }).operationId = ping.operationId;
    expect(checkOperationIds(doc)).toEqual({
      missing: [],
      duplicates: { [ping.operationId]: ['delete /services/{id}', 'post /webhooks/{id}/ping'] },
    });
  });

  it('reports an operation with no operationId as missing', () => {
    const doc = clone(loadDoc());
    delete (doc.paths['/services/{id}']!['delete'] as { operationId?: string }).operationId;
    expect(checkOperationIds(doc)).toEqual({ missing: ['delete /services/{id}'], duplicates: {} });
  });

  it('normalises path parameters', () => {
    expect(routeKeys([{ method: 'GET', path: '/a/:id/b/:deliveryId{[0-9]+}' }, { method: 'ALL', path: '/*' }])).toEqual([
      'get /a/{id}/b/{deliveryId}',
    ]);
  });
});
