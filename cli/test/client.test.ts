import { describe, expect, it } from 'vitest';
import { ApiError, createClient } from '../src/client.js';

function fake(respond: () => Response | Promise<Response> = () => new Response('[]')) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return respond();
  };
  return { client: createClient({ baseUrl: 'http://x/api', fetch: f }), calls };
}

describe('requests', () => {
  const cases: [string, (c: ReturnType<typeof fake>['client']) => Promise<unknown>, string, string][] = [
    ['listServices', (c) => c.listServices(), 'GET', '/services'],
    ['listServices archived', (c) => c.listServices({ archived: true }), 'GET', '/services?archived=true'],
    ['listServices team', (c) => c.listServices({ ownerTeam: 'a b&c' }), 'GET', '/services?owner_team=a+b%26c'],
    ['listServices q', (c) => c.listServices({ q: 'a b&c' }), 'GET', '/services?q=a+b%26c'],
    ['listServices all filters', (c) => c.listServices({ archived: true, ownerTeam: 'x', q: 'y' }), 'GET', '/services?archived=true&owner_team=x&q=y'],
    ['listAllActionItems serviceId', (c) => c.listAllActionItems({ status: 'open', owner: 'a@x.io', serviceId: 3 }), 'GET', '/action-items?status=open&owner=a%40x.io&service_id=3'],
    ['listAllActionItems team', (c) => c.listAllActionItems({ status: 'open', team: 'Payments' }), 'GET', '/action-items?status=open&team=Payments'],
    ['listAllActionItems team encoded', (c) => c.listAllActionItems({ status: 'open', serviceId: 3, team: 'a b&c' }), 'GET', '/action-items?status=open&service_id=3&team=a+b%26c'],
    ['listServices archived team', (c) => c.listServices({ archived: true, ownerTeam: 'x' }), 'GET', '/services?archived=true&owner_team=x'],
    ['archiveService', (c) => c.archiveService(3), 'POST', '/services/3/archive'],
    ['unarchiveService', (c) => c.unarchiveService(3), 'POST', '/services/3/unarchive'],
    ['listWebhooks', (c) => c.listWebhooks({ service_id: 2, paused: true }), 'GET', '/webhooks?service_id=2&paused=true'],
    ['editMaintenance', (c) => c.editMaintenance(7, { ends_at: '2026-01-07T05:00:00.000Z' }), 'PATCH', '/maintenance/7'],
    ['pauseWebhook', (c) => c.pauseWebhook(3), 'POST', '/webhooks/3/pause'],
    ['resumeWebhook', (c) => c.resumeWebhook(3), 'POST', '/webhooks/3/resume'],
    ['getServiceOnCall', (c) => c.getServiceOnCall(3), 'GET', '/services/3/on-call'],
    ['getAllOnCall', (c) => c.getAllOnCall(), 'GET', '/oncall'],
    ['getServiceAlerts', (c) => c.getServiceAlerts(3), 'GET', '/services/3/alerts'],
    ['getIncident', (c) => c.getIncident(4), 'GET', '/incidents/4'],
    ['acknowledgeIncident', (c) => c.acknowledgeIncident(4), 'POST', '/incidents/4/acknowledge'],
    ['resolveIncident', (c) => c.resolveIncident(4), 'POST', '/incidents/4/resolve'],
    ['listTimeline', (c) => c.listTimeline(4), 'GET', '/incidents/4/timeline'],
    ['listTimeline kind', (c) => c.listTimeline(4, { kind: 'status_change' }), 'GET', '/incidents/4/timeline?kind=status_change'],
    ['listEscalations', (c) => c.listEscalations(4), 'GET', '/incidents/4/escalations'],
    ['getIncidentPostmortem', (c) => c.getIncidentPostmortem(4), 'GET', '/incidents/4/postmortem'],
    ['createIncidentPostmortem', (c) => c.createIncidentPostmortem(4), 'POST', '/incidents/4/postmortem'],
    ['listPostmortems', (c) => c.listPostmortems(), 'GET', '/postmortems'],
    ['listPostmortems state', (c) => c.listPostmortems({ state: 'in_review' }), 'GET', '/postmortems?state=in_review'],
    ['listActionItems', (c) => c.listActionItems(7), 'GET', '/postmortems/7/action-items'],
    ['addNote', (c) => c.addNote(4, { body: 'hi', author: 'me' }), 'POST', '/incidents/4/timeline'],
    ['listMaintenanceOverlaps', (c) => c.listMaintenanceOverlaps({ from: '2026-01-07T00:00:00.000Z', to: '2026-01-08T23:59:59.999Z' }), 'GET', '/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-08T23%3A59%3A59.999Z'],
    ['listMaintenanceOverlaps with service', (c) => c.listMaintenanceOverlaps({ from: '2026-01-07T00:00:00.000Z', to: '2026-01-08T23:59:59.999Z', service_id: 1 }), 'GET', '/maintenance/overlaps?from=2026-01-07T00%3A00%3A00.000Z&to=2026-01-08T23%3A59%3A59.999Z&service_id=1'],
  ];
  it('acknowledgeIncident sends the note as a JSON body only when given', async () => {
    const { client, calls } = fake();
    await client.acknowledgeIncident(4, { note: 'on it' });
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ note: 'on it' }));
    await client.acknowledgeIncident(4);
    expect(calls[1]?.init?.body).toBeUndefined();
  });

  it('acknowledgeIncident and resolveIncident send the actor as a header when given', async () => {
    const { client, calls } = fake();
    await client.acknowledgeIncident(4, { actor: 'alice' });
    expect(calls[0]?.init?.headers).toEqual({ 'x-tidepool-user': 'alice' });
    await client.resolveIncident(4, { actor: 'bob' });
    expect(calls[1]?.init?.headers).toEqual({ 'x-tidepool-user': 'bob' });
  });

  it('acknowledgeIncident with both note and actor sends both', async () => {
    const { client, calls } = fake();
    await client.acknowledgeIncident(4, { note: 'on it', actor: 'alice' });
    expect(calls[0]?.init?.headers).toEqual({
      'content-type': 'application/json',
      'x-tidepool-user': 'alice',
    });
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ note: 'on it' }));
  });
  for (const [name, run, method, path] of cases) {
    it(`${name} uses ${method} ${path}`, async () => {
      const { client, calls } = fake();
      await run(client);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(`http://x/api${path}`);
      expect(calls[0]?.init?.method ?? 'GET').toBe(method);
    });
  }

  it('addNote sends a JSON body', async () => {
    const { client, calls } = fake();
    await client.addNote(4, { body: 'hi' });
    expect(calls[0]?.init?.body).toBe('{"body":"hi"}');
    expect(calls[0]?.init?.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('POST actions send no body', async () => {
    const { client, calls } = fake();
    await client.resolveIncident(1);
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  const emptyPage = () => new Response(JSON.stringify({ items: [], next_cursor: null }));

  it('omits empty filters from the query string and asks for 200-row pages', async () => {
    const { client, calls } = fake(emptyPage);
    await client.listIncidents({ service_id: 2, status: '', severity: undefined, owner: '' });
    expect(calls[0]?.url).toBe('http://x/api/incidents?service_id=2&include_old=true&paged=true&limit=200');
  });

  it('follows next_cursor and concatenates pages', async () => {
    const pages = [
      { items: [{ id: 3 }], next_cursor: 'c1' },
      { items: [{ id: 2 }], next_cursor: 'c2' },
      { items: [{ id: 1 }], next_cursor: null },
    ];
    const { client, calls } = fake(() => new Response(JSON.stringify(pages.shift())));
    const all = await client.listIncidents({ status: 'triggered' });
    expect(all.map((i) => i.id)).toEqual([3, 2, 1]);
    expect(calls.map((c) => new URL(c.url).searchParams.get('cursor'))).toEqual([null, 'c1', 'c2']);
    expect(new URL(calls[2]?.url ?? '').searchParams.get('status')).toBe('triggered');
  });

  it('stops at max despite a cursor and sizes the page to what is left', async () => {
    const pages = [
      { items: [{ id: 3 }, { id: 2 }], next_cursor: 'c1' },
      { items: [{ id: 1 }], next_cursor: 'c2' },
    ];
    const { client, calls } = fake(() => new Response(JSON.stringify(pages.shift())));
    const got = await client.listIncidents({ status: 'triggered', max: 3 });
    expect(got.map((i) => i.id)).toEqual([3, 2, 1]);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => new URL(c.url).searchParams.get('limit'))).toEqual(['3', '1']);
    expect(calls.some((c) => new URL(c.url).searchParams.has('max'))).toBe(false);
  });

  it('appends one tag param per tag', async () => {
    const { client, calls } = fake(emptyPage);
    await client.listIncidents({ tag: ['a', 'b'] });
    expect(calls[0]?.url).toBe('http://x/api/incidents?tag=a&tag=b&include_old=true&paged=true&limit=200');
    await client.listIncidents({ tag: [] });
    expect(calls[1]?.url).toBe('http://x/api/incidents?include_old=true&paged=true&limit=200');
  });

  it('PUTs the tags as JSON', async () => {
    const { client, calls } = fake();
    await client.setIncidentTags(3, ['a']);
    expect(calls[0]?.url).toBe('http://x/api/incidents/3/tags');
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(calls[0]?.init?.body).toBe('{"tags":["a"]}');
  });

  it('POSTs the on-call rotation as JSON to the encoded team', async () => {
    const { client, calls } = fake();
    await client.setOnCallRotation('a b/c', { people: ['Ada', 'Grace'], rotation_start: '2026-01-05' });
    expect(calls[0]?.url).toBe('http://x/api/oncall/a%20b%2Fc/rotation');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(calls[0]?.init?.body).toBe('{"people":["Ada","Grace"],"rotation_start":"2026-01-05"}');
  });

  it('PUTs the watchers as JSON', async () => {
    const { client, calls } = fake();
    await client.setIncidentWatchers(3, ['a@x.io']);
    expect(calls[0]?.url).toBe('http://x/api/incidents/3/watchers');
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(calls[0]?.init?.body).toBe('{"watchers":["a@x.io"]}');
  });

  it('passes owner through verbatim', async () => {
    const { client, calls } = fake(emptyPage);
    await client.listIncidents({ status: 'triggered', severity: ['SEV1'], owner: 'Foo@X.com ' });
    const url = new URL(calls[0]?.url ?? '');
    expect(url.searchParams.get('owner')).toBe('Foo@X.com ');
    expect(url.searchParams.get('status')).toBe('triggered');
    expect(url.searchParams.get('severity')).toBe('SEV1');
  });
});

describe('errors', () => {
  it('reads {error} from a JSON body', async () => {
    const { client } = fake(() => new Response(JSON.stringify({ error: 'nope' }), { status: 404 }));
    const e = await client.getIncident(1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 404, message: 'nope' });
  });

  it('falls back to the status text for non-JSON bodies', async () => {
    const { client } = fake(() => new Response('<html>', { status: 502, statusText: 'Bad Gateway' }));
    await expect(client.getIncident(1)).rejects.toMatchObject({ status: 502, message: 'Bad Gateway' });
  });

  it('falls back to a generic message without status text', async () => {
    const { client } = fake(() => new Response('x', { status: 500 }));
    await expect(client.getIncident(1)).rejects.toMatchObject({ message: 'Request failed with status 500' });
  });

  it('appends the first validation issue to a 400 message', async () => {
    const body = { error: 'invalid request', issues: [{ path: ['url'], message: 'Invalid url' }] };
    const { client } = fake(() => new Response(JSON.stringify(body), { status: 400 }));
    await expect(client.listServices()).rejects.toMatchObject({ status: 400, message: 'invalid request: url Invalid url' });
  });

  it('maps a network failure to ApiError with status 0', async () => {
    const f: typeof fetch = async () => {
      throw new Error('boom');
    };
    const client = createClient({ baseUrl: 'http://x', fetch: f });
    const e = await client.listServices().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 0, message: 'cannot reach http://x: boom' });
  });

  it('maps invalid JSON on a 200 to ApiError', async () => {
    const { client } = fake(() => new Response('not json'));
    await expect(client.listServices()).rejects.toMatchObject({ status: 200, message: 'invalid JSON in response' });
  });
});

describe('exportIncidentsCsv', () => {
  const filters = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T23:59:59.999Z' };

  it('returns the body untouched, keeping a leading BOM and CRLF', async () => {
    const body = '﻿id,title\r\n1,"a, ""b""\r\nc"\r\n';
    const { client, calls } = fake(() => new Response(new TextEncoder().encode(body)));
    expect(await client.exportIncidentsCsv(filters)).toBe(body);
    expect(calls[0]?.url).toBe(
      'http://x/api/reports/incidents.csv?from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-31T23%3A59%3A59.999Z',
    );
  });

  it('maps errors to ApiError', async () => {
    const { client } = fake(() => new Response('{"error":"bad range"}', { status: 400 }));
    await expect(client.exportIncidentsCsv(filters)).rejects.toMatchObject({ status: 400, message: 'bad range' });
  });
});

describe('timeout during the body', () => {
  it('reports the timeout, not invalid JSON', async () => {
    const { TimeoutError } = await import('../src/errors.js');
    const c = createClient({
      baseUrl: 'http://a',
      fetch: async () =>
        ({ ok: true, status: 200, json: async () => { throw new TimeoutError('timed out'); } }) as unknown as Response,
    });
    await expect(c.getSlo()).rejects.toThrow('timed out');
  });

  it('is not reported as cannot reach', async () => {
    const { TimeoutError } = await import('../src/errors.js');
    const c = createClient({ baseUrl: 'http://a', fetch: async () => { throw new TimeoutError('timed out'); } });
    await expect(c.getSlo()).rejects.toThrow(/^timed out$/);
  });
});
