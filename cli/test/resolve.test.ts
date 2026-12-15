import { describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { UsageError } from '../src/errors.js';
import { resolveService } from '../src/resolve.js';
import type { Service } from '../src/types.js';

const svc = (id: number, name: string): Service => ({
  id,
  name,
  owner_team: 't',
  priority: 1,
  escalation_timeout_minutes: 5,
  slo_target: 99.9,
  archived_at: null,
});

function clientWith(services: Service[]) {
  return createClient({ baseUrl: 'http://x', fetch: async () => new Response(JSON.stringify(services)) });
}

const sample = [svc(1, 'Billing'), svc(2, 'search'), svc(3, '404')];

describe('resolveService', () => {
  it('finds by id', async () => {
    expect((await resolveService(clientWith(sample), '2')).name).toBe('search');
  });

  it('finds by name, case-insensitively', async () => {
    expect((await resolveService(clientWith(sample), 'bILLING')).id).toBe(1);
  });

  it('lists available names for an unknown ref', async () => {
    const e = await resolveService(clientWith(sample), 'nope').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UsageError);
    expect((e as Error).message).toBe('unknown service "nope"; available: Billing, search, 404');
  });

  it('rejects an unknown numeric id, treating digits as an id only', async () => {
    await expect(resolveService(clientWith(sample), '404')).rejects.toBeInstanceOf(UsageError);
  });

  it('says so when no services exist', async () => {
    await expect(resolveService(clientWith([]), 'a')).rejects.toThrow('no services exist');
  });

  it('does not do partial matches', async () => {
    await expect(resolveService(clientWith(sample), 'bill')).rejects.toBeInstanceOf(UsageError);
  });

  it('reports ambiguous names', async () => {
    await expect(resolveService(clientWith([svc(1, 'A'), svc(2, 'a')]), 'a')).rejects.toThrow('ambiguous');
  });
});

describe('resolveService includeArchived', () => {
  const archived = { ...svc(9, 'old'), archived_at: '2026-01-01T00:00:00.000Z' };
  const fetchByQuery = (async (url: string) =>
    new Response(JSON.stringify(url.includes('archived=true') ? [...sample, archived] : sample))) as unknown as typeof fetch;
  const client = createClient({ baseUrl: 'http://x', fetch: fetchByQuery });

  it('hides archived services by default', async () => {
    await expect(resolveService(client, 'old')).rejects.toBeInstanceOf(UsageError);
  });

  it('finds an archived service with includeArchived', async () => {
    expect((await resolveService(client, 'old', { includeArchived: true })).id).toBe(9);
  });
});
