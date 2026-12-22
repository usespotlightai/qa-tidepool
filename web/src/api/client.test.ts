import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, incidentExportMarkdownUrl, incidentsCsvUrl } from './client';

function stub(status: number, body: unknown) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
}

describe('api client', () => {
  it('requests public incidents without credentials', async () => {
    const f = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    await createApiClient({ fetch: f }).getPublicIncidents();
    expect(f.mock.calls[0]?.[0]).toBe('/api/public/incidents');
    expect(JSON.stringify(f.mock.calls[0]?.[1] ?? {}).toLowerCase()).not.toContain('authorization');
  });

  it('requests public uptime without credentials', async () => {
    const f = stub(200, { days: 90, services: [] });
    await createApiClient({ fetch: f }).getPublicUptime();
    expect(f.mock.calls[0]?.[0]).toBe('/api/public/uptime');
    expect(new Headers(f.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  });

  it('requests public uptime for a day range', async () => {
    const f = stub(200, { days: 30, services: [] });
    await createApiClient({ fetch: f }).getPublicUptime(30);
    expect(f.mock.calls[0]?.[0]).toBe('/api/public/uptime?days=30');
  });

  it('requests public status without credentials', async () => {
    const f = stub(200, { generated_at: 'x', services: [] });
    await createApiClient({ fetch: f }).getPublicStatus();
    expect(f.mock.calls[0]?.[0]).toBe('/api/public/status');
    const headers = new Headers(f.mock.calls[0]?.[1]?.headers);
    expect(headers.has('authorization')).toBe(false);
  });

  it('requests the rotation and on-call paths', async () => {
    const f = stub(200, {});
    const client = createApiClient({ fetch: f });
    await client.getServiceRotation(5);
    await client.getServiceOnCall(5);
    expect(f.mock.calls[0]?.[0]).toBe('/api/services/5/rotation');
    expect(f.mock.calls[1]?.[0]).toBe('/api/services/5/on-call');
  });

  it('requests service stats', async () => {
    const f = stub(200, {});
    await createApiClient({ fetch: f }).getServiceStats(3);
    expect(f.mock.calls[0]?.[0]).toBe('/api/services/3/stats');
  });

  it('requests a service incidents with a limit', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listServiceIncidents(3, { limit: 5 });
    expect(f.mock.calls[0]?.[0]).toBe('/api/services/3/incidents?limit=5');
  });

  it('requests a service alerts with a limit', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listServiceAlerts(3, { limit: 10 });
    expect(f.mock.calls[0]?.[0]).toBe('/api/services/3/alerts?limit=10');
  });

  it('surfaces a 404 from on-call as an ApiError with status', async () => {
    const client = createApiClient({ fetch: stub(404, { error: 'rotation has not started' }) });
    await expect(client.getServiceOnCall(5)).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      message: 'rotation has not started',
    });
  });

  it('lists services and parses JSON', async () => {
    const services = [{ id: 1, name: 'api', owner_team: 'core', priority: 3 }];
    const f = stub(200, services);
    const client = createApiClient({ fetch: f });
    expect(await client.listServices()).toEqual(services);
    expect(f).toHaveBeenCalledWith('/api/services', undefined);
  });

  it('sends a url-encoded q, alone or with archived, and omits it when empty', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listServices({ q: 'a&b' });
    expect(f).toHaveBeenLastCalledWith('/api/services?q=a%26b', undefined);
    await client.listServices({ archived: true, q: 'x' });
    expect(f).toHaveBeenLastCalledWith('/api/services?archived=true&q=x', undefined);
    await client.listServices({ archived: false, q: '' });
    expect(f).toHaveBeenLastCalledWith('/api/services', undefined);
  });

  it('lists archived services only when asked', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listServices({ archived: true });
    expect(f).toHaveBeenCalledWith('/api/services?archived=true', undefined);
    await client.listServices({ archived: false });
    expect(f).toHaveBeenLastCalledWith('/api/services', undefined);
  });

  it('archives and unarchives a service with POST', async () => {
    const f = stub(200, { id: 4 });
    const client = createApiClient({ fetch: f });
    await client.archiveService(4);
    expect(f).toHaveBeenLastCalledWith('/api/services/4/archive', expect.objectContaining({ method: 'POST' }));
    await client.unarchiveService(4);
    expect(f).toHaveBeenLastCalledWith('/api/services/4/unarchive', expect.objectContaining({ method: 'POST' }));
  });

  it('deletes a service with DELETE and resolves a 204 to undefined', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await expect(createApiClient({ fetch: f }).deleteService(4)).resolves.toBeUndefined();
    expect(f.mock.calls[0]).toEqual(['/api/services/4', { method: 'DELETE' }]);
  });

  it("rejects a 409 service delete with the API's archive suggestion", async () => {
    const f = stub(409, { error: 'service has incidents (2); archive it instead with POST /services/4/archive', incident_count: 2, archive_url: '/services/4/archive' });
    const err = await createApiClient({ fetch: f }).deleteService(4).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).message).toBe('service has incidents (2); archive it instead with POST /services/4/archive');
  });

  it('creates a service with POST and JSON body', async () => {
    const f = stub(201, { id: 5, name: 'api', owner_team: 'platform', priority: 3, slo_target: 99.9, escalation_timeout_minutes: 15, archived_at: null });
    const created = await createApiClient({ fetch: f }).createService({ name: 'api', owner_team: 'platform' });
    expect(f.mock.calls[0]).toEqual([
      '/api/services',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'api', owner_team: 'platform' }) },
    ]);
    expect(created).toMatchObject({ id: 5, name: 'api' });
  });

  it('surfaces a 409 from createService as an ApiError', async () => {
    const client = createApiClient({ fetch: stub(409, { error: 'service name already in use' }) });
    await expect(client.createService({ name: 'api', owner_team: 'platform' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      message: 'service name already in use',
    });
  });

  it('exposes validation issues from createService', async () => {
    const f = stub(400, { error: 'invalid request', issues: [{ path: ['name'], message: 'must not contain line breaks' }] });
    const err = await createApiClient({ fetch: f }).createService({ name: 'api', owner_team: 'platform' }).catch((e) => e);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).issues).toEqual([{ path: ['name'], message: 'must not contain line breaks' }]);
  });

  it('fetches the SLO reports', async () => {
    const f = stub(200, []);
    expect(await createApiClient({ fetch: f }).getSlo()).toEqual([]);
    expect(f).toHaveBeenCalledWith('/api/slo', undefined);
  });

  it('fetches SLO reports filtered by team', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).getSlo({ team: 'platform' });
    expect(f).toHaveBeenCalledWith('/api/slo?team=platform', undefined);
  });

  it('URL-encodes team in SLO request', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).getSlo({ team: 'a b&c' });
    expect(f).toHaveBeenCalledWith('/api/slo?team=a+b%26c', undefined);
  });

  it('surfaces a failing SLO request as an ApiError', async () => {
    const client = createApiClient({ fetch: stub(500, { error: 'db down' }) });
    await expect(client.getSlo()).rejects.toMatchObject({ name: 'ApiError', status: 500, message: 'db down' });
  });

  it('honours a custom base URL', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f, baseUrl: 'http://x/y' }).listServices();
    expect(f.mock.calls[0]?.[0]).toBe('http://x/y/services');
  });

  it('builds the incident query string and omits empty filters', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ service_id: 2, status: 'triggered', severity: 'SEV1' });
    await client.listIncidents({ status: undefined, severity: '' });
    await client.listIncidents();
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?service_id=2&status=triggered&severity=SEV1');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents');
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents');
  });

  it('sends created_after and created_before URL-encoded, and omits empty ones', async () => {
    const f = stub(200, { items: [], next_cursor: null });
    const client = createApiClient({ fetch: f });
    const range = { created_after: '2026-12-01T00:00:00.000Z', created_before: '2026-12-07T23:59:59.999Z' };
    await client.listIncidents(range);
    await client.listIncidentsPage(range);
    await client.listIncidentsPage({ created_after: '', created_before: '' });
    const qs = 'created_after=2026-12-01T00%3A00%3A00.000Z&created_before=2026-12-07T23%3A59%3A59.999Z';
    expect(f.mock.calls[0]?.[0]).toBe(`/api/incidents?${qs}`);
    expect(f.mock.calls[1]?.[0]).toBe(`/api/incidents?${qs}&paged=true`);
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents?paged=true');
  });

  it('sends q URL-encoded on a page request', async () => {
    const f = stub(200, { items: [], next_cursor: null });
    await createApiClient({ fetch: f }).listIncidentsPage({ q: 'x y&z' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?q=x+y%26z&paged=true');
  });

  it('requests a page with paged=true, limit and cursor', async () => {
    const f = stub(200, { items: [], next_cursor: null });
    const client = createApiClient({ fetch: f });
    await client.listIncidentsPage({ status: 'triggered', owner: 'ada@example.com', limit: 50, cursor: 'abc' });
    await client.listIncidentsPage();
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?status=triggered&owner=ada%40example.com&limit=50&cursor=abc&paged=true');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents?paged=true');
  });

  describe('listIncidentsPage total', () => {
    const withHeader = (value: string | null) => {
      const headers = new Headers({ 'content-type': 'application/json' });
      if (value !== null) headers.set('X-Total-Count', value);
      const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers }));
      return createApiClient({ fetch: f });
    };

    it('reads X-Total-Count', async () => {
      expect((await withHeader('42').listIncidentsPage()).total).toBe(42);
    });

    it.each([null, 'abc', '-1', '', '1.5'])('gives null for header %s', async (value) => {
      expect((await withHeader(value).listIncidentsPage()).total).toBeNull();
    });
  });

  it('sends include_old=true only when truthy', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ include_old: true });
    await client.listIncidents({ include_old: false });
    await client.listIncidentsPage({ include_old: true });
    await client.listIncidentsPage({ include_old: false });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?include_old=true');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents');
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents?include_old=true&paged=true');
    expect(f.mock.calls[3]?.[0]).toBe('/api/incidents?paged=true');
  });

  it('sends responder when set and omits it when empty', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ responder: 'sam' });
    await client.listIncidents({ responder: '' });
    await client.listIncidentsPage({ responder: 'sam' });
    await client.listIncidentsPage({ responder: '' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?responder=sam');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents');
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents?responder=sam&paged=true');
    expect(f.mock.calls[3]?.[0]).toBe('/api/incidents?paged=true');
  });

  it('sends unassigned=true only when truthy', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ unassigned: true });
    await client.listIncidents({ unassigned: false });
    await client.listIncidentsPage({ unassigned: true });
    await client.listIncidentsPage({ unassigned: false });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?unassigned=true');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents');
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents?unassigned=true&paged=true');
    expect(f.mock.calls[3]?.[0]).toBe('/api/incidents?paged=true');
  });

  it('sends the order param on page requests, alongside filters and the cursor', async () => {
    const f = stub(200, { items: [], next_cursor: null });
    const client = createApiClient({ fetch: f });
    await client.listIncidentsPage({ order: 'asc' });
    await client.listIncidentsPage({ status: 'triggered', order: 'asc', cursor: 'abc' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?order=asc&paged=true');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents?status=triggered&order=asc&cursor=abc&paged=true');
  });

  it('repeats the tag param per tag on a page request', async () => {
    const f = stub(200, { items: [], next_cursor: null });
    const client = createApiClient({ fetch: f });
    await client.listIncidentsPage({ tag: ['a', 'b'] });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?tag=a&tag=b&paged=true');
  });

  it('sends the owner filter, encoded, alongside others, and omits it when empty', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ owner: 'ada@example.com' });
    await client.listIncidents({ status: 'triggered', owner: 'ada@example.com' });
    await client.listIncidents({ owner: '' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?owner=ada%40example.com');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents?status=triggered&owner=ada%40example.com');
    expect(f.mock.calls[2]?.[0]).toBe('/api/incidents');
  });

  it('sends one tag param per tag', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listIncidents({ tag: ['a', 'b'] });
    await client.listIncidents({ tag: [] });
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents?tag=a&tag=b');
    expect(f.mock.calls[1]?.[0]).toBe('/api/incidents');
  });

  it('builds the action item query string', async () => {
    const f = stub(200, []);
    const client = createApiClient({ fetch: f });
    await client.listActionItems({ overdue: true, status: 'open' });
    await client.listActionItems({ overdue: false, status: '' });
    await client.listActionItems();
    expect(f.mock.calls[0]?.[0]).toBe('/api/action-items?overdue=true&status=open');
    expect(f.mock.calls[1]?.[0]).toBe('/api/action-items');
    expect(f.mock.calls[2]?.[0]).toBe('/api/action-items');
  });

  it('sends the team filter to listActionItems', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listActionItems({ team: 'core', status: 'open' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/action-items?team=core&status=open');
  });

  it('creates an action item with a POST and JSON body', async () => {
    const f = stub(201, { id: 4, title: 'New task' });
    await createApiClient({ fetch: f }).createActionItem(10, { title: 'New task', owner_email: 'alice@example.com', due_date: '2026-12-20' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/postmortems/10/action-items');
    const init = f.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ title: 'New task', owner_email: 'alice@example.com', due_date: '2026-12-20' }));
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
  });

  it('patches an action item with a JSON body', async () => {
    const f = stub(200, { id: 4 });
    await createApiClient({ fetch: f }).updateActionItem(4, { status: 'done' });
    expect(f.mock.calls[0]?.[0]).toBe('/api/action-items/4');
    const init = f.mock.calls[0]?.[1];
    expect(init?.method).toBe('PATCH');
    expect(init?.body).toBe('{"status":"done"}');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
  });

  it('deletes an action item', async () => {
    const f = stub(204, undefined);
    await expect(createApiClient({ fetch: f }).deleteActionItem(4)).resolves.toBeUndefined();
    expect(f.mock.calls[0]?.[0]).toBe('/api/action-items/4');
    expect(f.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('gets an incident', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).getIncident(5);
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents/5');
  });

  it('gets a service', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).getService(5);
    expect(f.mock.calls[0]?.[0]).toBe('/api/services/5');
  });

  it('throws ApiError 404 for an unknown service', async () => {
    const client = createApiClient({ fetch: stub(404, { error: 'nope' }) });
    const err = await client.getService(1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404 });
  });

  it('acknowledges and resolves with POST', async () => {
    const f = stub(200, { id: 5 });
    const client = createApiClient({ fetch: f });
    await client.acknowledgeIncident(5);
    await client.resolveIncident(5);
    expect(f.mock.calls[0]).toEqual(['/api/incidents/5/acknowledge', { method: 'POST' }]);
    expect(f.mock.calls[1]).toEqual(['/api/incidents/5/resolve', { method: 'POST' }]);
  });

  it('acknowledges with a note in a JSON body', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).acknowledgeIncident(5, { note: 'on it' });
    expect(f.mock.calls[0]).toEqual([
      '/api/incidents/5/acknowledge',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"note":"on it"}' },
    ]);
  });

  it('reopens an incident with POST', async () => {
    const f = stub(200, { id: 5 });
    const client = createApiClient({ fetch: f });
    await client.reopenIncident(5);
    expect(f.mock.calls[0]).toEqual(['/api/incidents/5/reopen', { method: 'POST' }]);
  });

  it('reopens with a note in a JSON body', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).reopenIncident(5, { note: 'investigating again' });
    expect(f.mock.calls[0]).toEqual([
      '/api/incidents/5/reopen',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"note":"investigating again"}' },
    ]);
  });

  it('creates an incident with a POST and JSON body', async () => {
    const f = stub(201, { id: 9, severity: 'SEV3', severity_capped_from: 'SEV1' });
    const created = await createApiClient({ fetch: f }).createIncident({ service_id: 2, title: 'DB down', severity: 'SEV1' });
    expect(f.mock.calls[0]).toEqual([
      '/api/incidents',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service_id: 2, title: 'DB down', severity: 'SEV1' }) },
    ]);
    expect(created).toMatchObject({ id: 9, severity_capped_from: 'SEV1' });
  });

  it('lists the timeline', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listTimeline(5);
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents/5/timeline');
  });

  it('lists escalations', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listEscalations(5);
    expect(f.mock.calls[0]?.[0]).toBe('/api/incidents/5/escalations');
  });

  it('adds a note with a JSON body', async () => {
    const f = stub(201, { id: 1 });
    await createApiClient({ fetch: f }).addNote(5, { body: 'hi', author: 'sam' });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/timeline');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ body: 'hi', author: 'sam' });
  });

  it('lists public updates with a GET', async () => {
    const f = stub(200, []);
    await createApiClient({ fetch: f }).listPublicUpdates(5);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/public-updates');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('posts a public update with a JSON body', async () => {
    const f = stub(201, { id: 1 });
    await createApiClient({ fetch: f }).addPublicUpdate(5, { status: 'identified', message: 'found it' });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/public-updates');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ status: 'identified', message: 'found it' });
  });

  it('replaces watchers with a PUT and JSON body', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).setIncidentWatchers(5, ['a@example.com']);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/watchers');
    expect(init?.method).toBe('PUT');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ watchers: ['a@example.com'] });
  });

  it('replaces tags with a PUT and JSON body', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).setIncidentTags(5, ['db', 'prod']);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/tags');
    expect(init?.method).toBe('PUT');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ tags: ['db', 'prod'] });
  });

  it('sets the owner with a PATCH and JSON body, and clears it with null', async () => {
    const f = stub(200, { id: 5 });
    const client = createApiClient({ fetch: f });
    await client.setIncidentOwner(5, { name: 'Ada', email: 'ada@example.com' });
    await client.setIncidentOwner(5, null);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('/api/incidents/5/owner');
    expect(init?.method).toBe('PATCH');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ name: 'Ada', email: 'ada@example.com' });
    expect(f.mock.calls[1]?.[1]?.body).toBe('null');
  });

  it.each([404, 409, 400])('throws ApiError with the API message for %i', async (status) => {
    const client = createApiClient({ fetch: stub(status, { error: 'nope' }) });
    const err = await client.getIncident(1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status, message: 'nope' });
  });

  it('falls back to a generic message when the error body is not JSON', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('boom', { status: 500 }));
    const err = await createApiClient({ fetch: f }).listServices().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500 });
  });

  // The next tests pin current behaviour: a 2xx non-JSON body surfaces the raw
  // SyntaxError from res.json(), and a rejected fetch passes through unwrapped.
  const calls = {
    listServices: (c: ReturnType<typeof createApiClient>) => c.listServices(),
    createService: (c: ReturnType<typeof createApiClient>) =>
      c.createService({ name: 'api', owner_team: 'platform' }),
  };

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    '%s rejects with a raw SyntaxError when a 2xx body is not JSON',
    async (name) => {
      const f = vi.fn<typeof fetch>(
        async () =>
          new Response('<!doctype html><html></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      );
      const err = await calls[name](createApiClient({ fetch: f })).catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(ApiError);
      expect(err).toBeInstanceOf(SyntaxError);
    },
  );

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    '%s rejects with the same error when fetch rejects',
    async (name) => {
      const failure = new TypeError('Failed to fetch');
      const f = vi.fn<typeof fetch>().mockRejectedValue(failure);
      const err = await calls[name](createApiClient({ fetch: f })).catch((e: unknown) => e);
      expect(err).toBe(failure);
      expect(err).not.toBeInstanceOf(ApiError);
    },
  );

  it('calls the postmortem endpoints with the right method and body', async () => {
    const f = stub(200, {});
    const client = createApiClient({ fetch: f });
    await client.getIncidentPostmortem(3);
    await client.createPostmortem(3);
    await client.updatePostmortem(9, { summary: 's', root_cause: 'r' });
    await client.submitPostmortem(9);
    await client.returnPostmortem(9);
    await client.publishPostmortem(9);
    expect(f.mock.calls.map((c) => [c[0], c[1]?.method])).toEqual([
      ['/api/incidents/3/postmortem', undefined],
      ['/api/incidents/3/postmortem', 'POST'],
      ['/api/postmortems/9', 'PATCH'],
      ['/api/postmortems/9/submit', 'POST'],
      ['/api/postmortems/9/return', 'POST'],
      ['/api/postmortems/9/publish', 'POST'],
    ]);
    expect(f.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ summary: 's', root_cause: 'r' }));
  });

  it('maps postmortem 400/409 errors to ApiError messages', async () => {
    const c400 = createApiClient({ fetch: stub(400, { error: 'missing required fields: summary, impact' }) });
    await expect(c400.submitPostmortem(1)).rejects.toMatchObject({ status: 400, message: 'missing required fields: summary, impact' });
    const c409 = createApiClient({ fetch: stub(409, { error: 'postmortem is published' }) });
    await expect(c409.updatePostmortem(1, {})).rejects.toMatchObject({ status: 409, message: 'postmortem is published' });
  });
  it('calls the maintenance endpoints', async () => {
    const f = stub(200, {});
    const client = createApiClient({ fetch: f });
    const input = { title: 't', description: 'd', starts_at: '2026-12-01T02:00:00.000Z', ends_at: '2026-12-01T03:00:00.000Z' };
    await client.listMaintenance(5);
    await client.createMaintenance(5, input);
    await client.updateMaintenance(9, { title: 'x' });
    await client.cancelMaintenance(9);
    expect(f.mock.calls[0]).toEqual(['/api/services/5/maintenance', undefined]);
    expect(f.mock.calls[1]).toEqual([
      '/api/services/5/maintenance',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) },
    ]);
    expect(f.mock.calls[2]).toEqual([
      '/api/maintenance/9',
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x' }) },
    ]);
    expect(f.mock.calls[3]).toEqual(['/api/maintenance/9/cancel', { method: 'POST' }]);
  });

  it('updateService sends a JSON PATCH', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).updateService(5, { priority: 2 });
    expect(f.mock.calls[0]).toEqual([
      '/api/services/5',
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ priority: 2 }) },
    ]);
  });

  it('updateIncident sends a JSON PATCH', async () => {
    const f = stub(200, { id: 5 });
    await createApiClient({ fetch: f }).updateIncident(5, { title: 'New title', severity: 'SEV1' });
    expect(f.mock.calls[0]).toEqual([
      '/api/incidents/5',
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'New title', severity: 'SEV1' }) },
    ]);
  });

  it('includes zod issue messages in a 400 error', async () => {
    const client = createApiClient({
      fetch: stub(400, { error: 'invalid request', issues: [{ message: 'a is bad' }, { message: 'b is bad' }] }),
    });
    await expect(client.listMaintenance(1)).rejects.toMatchObject({ status: 400, message: 'invalid request: a is bad; b is bad' });
  });

  it('keeps the plain error for a 400 without issues and for a 409', async () => {
    await expect(createApiClient({ fetch: stub(400, { error: 'invalid request' }) }).listMaintenance(1)).rejects.toMatchObject({ message: 'invalid request' });
    await expect(createApiClient({ fetch: stub(409, { error: 'maintenance window overlaps window 3' }) }).listMaintenance(1)).rejects.toMatchObject({
      status: 409,
      message: 'maintenance window overlaps window 3',
    });
  });

  it('calls the webhook endpoints', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    const client = createApiClient({ fetch: f });
    const json = { 'content-type': 'application/json' };
    await client.listWebhooks();
    await client.getWebhook(4);
    await client.createWebhook({ url: 'https://x.test/h', event_types: ['budget.alert'] });
    await client.updateWebhook(4, { service_id: null });
    await client.pauseWebhook(4);
    await client.resumeWebhook(4);
    expect(f.mock.calls).toEqual([
      ['/api/webhooks', undefined],
      ['/api/webhooks/4', undefined],
      ['/api/webhooks', { method: 'POST', headers: json, body: JSON.stringify({ url: 'https://x.test/h', event_types: ['budget.alert'] }) }],
      ['/api/webhooks/4', { method: 'PATCH', headers: json, body: JSON.stringify({ service_id: null }) }],
      ['/api/webhooks/4/pause', { method: 'POST' }],
      ['/api/webhooks/4/resume', { method: 'POST' }],
    ]);
  });

  it('calls the channel endpoints with the team name encoded', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('[]', { status: 200 }));
    const client = createApiClient({ fetch: f });
    await client.listChannels('data eng');
    await client.listChannels('data eng', {});
    await client.listChannels('data eng', { kind: 'slack' });
    await client.createChannel('data eng', { kind: 'email', address: 'a@example.com' });
    expect(f.mock.calls).toEqual([
      ['/api/teams/data%20eng/channels', undefined],
      ['/api/teams/data%20eng/channels', undefined],
      ['/api/teams/data%20eng/channels?kind=slack', undefined],
      ['/api/teams/data%20eng/channels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'email', address: 'a@example.com' }) }],
    ]);
    const g = vi.fn<typeof fetch>(async () => new Response('{"id":1,"name":"new"}', { status: 200 }));
    await expect(createApiClient({ fetch: g }).updateChannel('platform', 1, { name: 'new' })).resolves.toEqual({ id: 1, name: 'new' });
    expect(g.mock.calls[0]).toEqual(['/api/teams/platform/channels/1', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'new' }) }]);
    const h = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await expect(createApiClient({ fetch: h }).deleteChannel('platform', 3)).resolves.toBeUndefined();
    expect(h.mock.calls[0]).toEqual(['/api/teams/platform/channels/3', { method: 'DELETE' }]);
  });

  it('exposes issues with their path on a 400', async () => {
    const f = stub(400, { error: 'invalid request', issues: [{ path: ['address'], message: 'must be a valid email' }] });
    const err = await createApiClient({ fetch: f }).createChannel('platform', { kind: 'email', address: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('invalid request: must be a valid email');
    expect((err as ApiError).issues).toEqual([{ path: ['address'], message: 'must be a valid email' }]);
  });

  it('resolves a 204 webhook delete without parsing a body', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await expect(createApiClient({ fetch: f }).deleteWebhook(4)).resolves.toBeUndefined();
    expect(f.mock.calls[0]).toEqual(['/api/webhooks/4', { method: 'DELETE' }]);
  });

  it('calls the webhook delivery log, redeliver and ping endpoints', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    const client = createApiClient({ fetch: f });
    await client.listWebhookDeliveries(4);
    await client.listWebhookDeliveries(4, { status: 'failed', before: 9 });
    await client.listWebhookDeliveries(4, { event_type: 'incident.escalated' });
    await client.listWebhookDeliveries(4, { before: 9, event_type: 'webhook.ping', status: 'failed' });
    await client.redeliverWebhook(4, 7);
    await client.pingWebhook(4);
    expect(f.mock.calls).toEqual([
      ['/api/webhooks/4/deliveries', undefined],
      ['/api/webhooks/4/deliveries?status=failed&before=9', undefined],
      ['/api/webhooks/4/deliveries?event_type=incident.escalated', undefined],
      ['/api/webhooks/4/deliveries?status=failed&event_type=webhook.ping&before=9', undefined],
      ['/api/webhooks/4/deliveries/7/redeliver', { method: 'POST' }],
      ['/api/webhooks/4/ping', { method: 'POST' }],
    ]);
  });

  it('calls the report endpoints, skipping empty filters', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    const client = createApiClient({ fetch: f });
    await client.getResponseTimes();
    await client.getResponseTimes({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T23:59:59.999Z', team: '' });
    await client.getVolume({ team: 'platform' });
    await client.getResponseTimes({ team: 'platform', service_id: '3' });
    await client.getVolume({ service_id: '' });
    expect(f.mock.calls).toEqual([
      ['/api/reports/response-times', undefined],
      ['/api/reports/response-times?from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-30T23%3A59%3A59.999Z', undefined],
      ['/api/reports/volume?team=platform', undefined],
      ['/api/reports/response-times?team=platform&service_id=3', undefined],
      ['/api/reports/volume', undefined],
    ]);
  });

  it('builds the incidents CSV url', () => {
    expect(incidentsCsvUrl('a', 'b')).toBe('/api/reports/incidents.csv?from=a&to=b');
    expect(incidentsCsvUrl('a', 'b', 'x y', undefined, '/base')).toBe('/base/reports/incidents.csv?from=a&to=b&team=x+y');
    expect(incidentsCsvUrl('a', 'b', 'x', '7')).toBe('/api/reports/incidents.csv?from=a&to=b&team=x&service_id=7');
    expect(incidentsCsvUrl('a', 'b', '', '')).toBe('/api/reports/incidents.csv?from=a&to=b');
    expect(incidentsCsvUrl('a', 'b', undefined, undefined, '/api', true)).toBe('/api/reports/incidents.csv?from=a&to=b&include_loadtest=true');
    expect(incidentsCsvUrl('a', 'b', undefined, undefined, '/api', false)).toBe('/api/reports/incidents.csv?from=a&to=b');
    expect(incidentsCsvUrl('a', 'b', undefined, undefined, '/api', false, ['SEV2', 'SEV1'])).toBe('/api/reports/incidents.csv?from=a&to=b&severity=SEV1&severity=SEV2');
    expect(incidentsCsvUrl('a', 'b', undefined, undefined, '/api', false, [])).toBe('/api/reports/incidents.csv?from=a&to=b');
    expect(incidentsCsvUrl('a', 'b', 't', '7', '/api', true, ['SEV3'])).toBe('/api/reports/incidents.csv?from=a&to=b&team=t&service_id=7&include_loadtest=true&severity=SEV3');
  });

  it('builds the incident Markdown export url', () => {
    expect(incidentExportMarkdownUrl(7)).toBe('/api/incidents/7/export?format=md');
    expect(incidentExportMarkdownUrl(7, '/base')).toBe('/base/incidents/7/export?format=md');
  });
});
