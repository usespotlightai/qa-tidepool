import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import { browserTimeZone, formatTime } from '../format';
import type { Escalation, TimelineEntry } from '../api/types';
import { TimeZoneProvider, TimeZoneSelect } from '../TimeZoneContext';
import { makeTestQueryClient, makeFakeClient, makeIncident, makeService } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

function entry(overrides: Partial<TimelineEntry> = {}): TimelineEntry {
  return {
    id: 1,
    incident_id: 1,
    kind: 'note',
    body: 'a note',
    author: 'sam',
    created_at: '2026-01-01T10:05:00.000Z',
    ...overrides,
  };
}

function escalation(overrides: Partial<Escalation> = {}): Escalation {
  return {
    id: 1,
    incident_id: 1,
    from_name: 'Ada',
    to_name: 'Grace',
    to_email: 'grace@example.com',
    created_at: '2026-01-01T10:15:00.000Z',
    ...overrides,
  };
}

function setup(overrides: Partial<ApiClient> = {}, route: string | { pathname: string; state: unknown } = '/incidents/1') {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident()),
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    ...overrides,
  });
  render(
    <QueryClientProvider client={makeTestQueryClient()}>
<ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/incidents/:id" element={<IncidentDetailPage />} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>
</QueryClientProvider>,
  );
  return client;
}

describe('IncidentDetailPage', () => {
  it('titles the tab with the incident id before the data loads', () => {
    setup({ getIncident: vi.fn().mockReturnValue(new Promise(() => {})) }, '/incidents/42');
    expect(document.title).toBe('Incident #42 · Tidepool');
  });

  it('shows loading first', () => {
    setup({ getIncident: vi.fn().mockReturnValue(new Promise(() => {})) });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('renders incident fields and omits null timestamps', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: 'Something broke' })).toBeInTheDocument();
    expect(screen.getByText('SEV2')).toBeInTheDocument();
    expect(screen.getByText('triggered')).toBeInTheDocument();
    const serviceLink = screen.getByRole('link', { name: 'api' });
    expect(serviceLink).toHaveAttribute('href', '/services/1');
    expect(serviceLink.parentElement).toHaveTextContent('Service: api (platform)');
    expect(screen.getByText('Responder: Unassigned')).toBeInTheDocument();
    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.queryByText('Acknowledged')).not.toBeInTheDocument();
    expect(screen.queryByText('Resolved')).not.toBeInTheDocument();
  });

  it('shows the owner name and a mailto link to their email', async () => {
    setup({
      getIncident: vi
        .fn()
        .mockResolvedValue(makeIncident({ owner_name: 'Ada Lovelace', owner_email: 'ada@example.com' })),
    });
    expect(await screen.findByText(/Ada Lovelace/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ada@example.com' })).toHaveAttribute('href', 'mailto:ada@example.com');
  });

  it('shows Unowned when the incident has no owner', async () => {
    setup();
    expect(await screen.findByText('Owner: Unowned')).toBeInTheDocument();
  });

  it('shows responder and all timestamps when present', async () => {
    setup({
      getIncident: vi.fn().mockResolvedValue(
        makeIncident({
          status: 'resolved',
          responder: 'kim',
          acknowledged_at: '2026-01-01T10:10:00.000Z',
          resolved_at: '2026-01-01T11:00:00.000Z',
        }),
      ),
    });
    expect(await screen.findByText('Responder: kim')).toBeInTheDocument();
    expect(screen.getByText('Acknowledged')).toBeInTheDocument();
    expect(screen.getByText('Resolved')).toBeInTheDocument();
  });

  it('shows acknowledged_by and resolved_by names next to their timestamps', async () => {
    setup({
      getIncident: vi.fn().mockResolvedValue(
        makeIncident({
          status: 'resolved',
          acknowledged_at: '2026-01-01T10:10:00.000Z',
          acknowledged_by: 'alice',
          resolved_at: '2026-01-01T11:00:00.000Z',
          resolved_by: 'bob',
        }),
      ),
    });
    await screen.findByText('Acknowledged');
    expect(screen.getByText(/by alice/)).toBeInTheDocument();
    expect(screen.getByText(/by bob/)).toBeInTheDocument();
  });

  it('omits the name when acknowledged_by or resolved_by are null', async () => {
    setup({
      getIncident: vi.fn().mockResolvedValue(
        makeIncident({
          status: 'resolved',
          acknowledged_at: '2026-01-01T10:10:00.000Z',
          acknowledged_by: null,
          resolved_at: '2026-01-01T11:00:00.000Z',
          resolved_by: null,
        }),
      ),
    });
    await screen.findByText('Acknowledged');
    expect(screen.queryByText(/by /)).not.toBeInTheDocument();
  });

  it('shows only the resolver name in a resolved incident', async () => {
    setup({
      getIncident: vi.fn().mockResolvedValue(
        makeIncident({
          status: 'resolved',
          acknowledged_at: '2026-01-01T10:10:00.000Z',
          resolved_at: '2026-01-01T11:00:00.000Z',
          resolved_by: 'charlie',
        }),
      ),
    });
    await screen.findByText('Resolved');
    expect(screen.getByText(/by charlie/)).toBeInTheDocument();
  });

  it('shows time to acknowledge and no time to resolve on an acknowledged incident', async () => {
    setup({
      getIncident: vi
        .fn()
        .mockResolvedValue(makeIncident({ status: 'acknowledged', acknowledged_at: '2026-01-01T10:05:00.000Z' })),
    });
    const term = await screen.findByText('Acknowledged after');
    expect(term.tagName).toBe('DT');
    expect(term.nextElementSibling).toHaveTextContent(/^5m$/);
    expect(screen.queryByText('Resolved after')).not.toBeInTheDocument();
  });

  it('shows time to acknowledge and time to resolve, both from creation, on a resolved incident', async () => {
    setup({
      getIncident: vi.fn().mockResolvedValue(
        makeIncident({
          status: 'resolved',
          acknowledged_at: '2026-01-01T10:05:00.000Z',
          resolved_at: '2026-01-01T11:05:00.000Z',
        }),
      ),
    });
    expect((await screen.findByText('Acknowledged after')).nextElementSibling).toHaveTextContent(/^5m$/);
    expect(screen.getByText('Resolved after').nextElementSibling).toHaveTextContent(/^1h 5m$/);
  });

  it('shows neither duration on a triggered incident', async () => {
    setup();
    await screen.findByText('Created');
    expect(screen.queryByText('Acknowledged after')).not.toBeInTheDocument();
    expect(screen.queryByText('Resolved after')).not.toBeInTheDocument();
  });

  it('shows only time to resolve when the incident was never acknowledged', async () => {
    setup({
      getIncident: vi
        .fn()
        .mockResolvedValue(makeIncident({ status: 'resolved', acknowledged_at: null, resolved_at: '2026-01-01T11:05:00.000Z' })),
    });
    expect((await screen.findByText('Resolved after')).nextElementSibling).toHaveTextContent(/^1h 5m$/);
    expect(screen.queryByText('Acknowledged after')).not.toBeInTheDocument();
  });

  it('hides time to resolve when resolved_at is before created_at', async () => {
    setup({
      getIncident: vi
        .fn()
        .mockResolvedValue(makeIncident({ status: 'resolved', resolved_at: '2026-01-01T09:00:00.000Z' })),
    });
    await screen.findByText('Resolved');
    expect(screen.queryByText('Resolved after')).not.toBeInTheDocument();
  });

  it('falls back when the service is unknown', async () => {
    setup({ listServices: vi.fn().mockResolvedValue([]) });
    const link = await screen.findByRole('link', { name: 'Service #1' });
    expect(link).toHaveAttribute('href', '/services/1');
    expect(link.parentElement).toHaveTextContent(/^Service: Service #1$/);
  });

  it('shows tag chips, and none when untagged', async () => {
    setup({ getIncident: vi.fn().mockResolvedValue(makeIncident({ tags: ['db', 'prod'] })) });
    const list = await screen.findByRole('list', { name: 'Tags' });
    expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['db', 'prod']);
  });

  it('shows no tag list when untagged', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Something broke' });
    expect(screen.queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument();
  });

  it('renders timeline in API order and distinguishes kinds', async () => {
    setup({
      listTimeline: vi.fn().mockResolvedValue([
        entry({ id: 1, body: 'first', author: null, kind: 'status_change' }),
        entry({ id: 2, body: 'second' }),
      ]),
    });
    const items = await screen.findAllByRole('listitem');
    const [first, second] = items;
    if (!first || !second) throw new Error('expected two entries');
    expect(items).toHaveLength(2);
    expect(first).toHaveTextContent('first');
    expect(first).toHaveAttribute('data-kind', 'status_change');
    expect(first).toHaveTextContent('system');
    expect(within(first).getByText(/Status change/)).toBeInTheDocument();
    expect(second).toHaveTextContent('second');
    expect(second).toHaveAttribute('data-kind', 'note');
    expect(second).toHaveTextContent('sam');
    expect(within(second).queryByText(/Status change/)).not.toBeInTheDocument();
  });

  it('hides non-note entries when Notes only is checked', async () => {
    setup({
      listTimeline: vi.fn().mockResolvedValue([
        entry({ id: 1, body: 'changed', author: null, kind: 'status_change' }),
        entry({ id: 2, body: 'a note' }),
        entry({ id: 3, body: 'paged', author: null, kind: 'escalation' }),
      ]),
    });
    expect(await screen.findAllByRole('listitem')).toHaveLength(3);
    const box = screen.getByRole('checkbox', { name: 'Notes only' });
    expect(box).not.toBeChecked();
    const search = window.location.search;
    await userEvent.click(box);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('a note');
    expect(window.location.search).toBe(search);
    await userEvent.click(box);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('shows "No notes yet." when Notes only hides everything', async () => {
    setup({
      listTimeline: vi.fn().mockResolvedValue([entry({ id: 1, body: 'changed', author: null, kind: 'status_change' })]),
    });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Notes only' }));
    expect(screen.getByText('No notes yet.')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByRole('checkbox', { name: 'Notes only' })).toBeInTheDocument();
  });

  it('has no Notes only checkbox for an empty timeline', async () => {
    setup({ listTimeline: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText('No timeline entries yet.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Notes only' })).not.toBeInTheDocument();
  });

  it('renders an Escalation badge for escalation entries', async () => {
    setup({
      listTimeline: vi.fn().mockResolvedValue([
        entry({ id: 1, body: 'paged bob', author: null, kind: 'escalation' }),
        entry({ id: 2, body: 'plain' }),
      ]),
    });
    const items = await screen.findAllByRole('listitem');
    const [first, second] = items;
    if (!first || !second) throw new Error('expected two entries');
    expect(first).toHaveAttribute('data-kind', 'escalation');
    expect(within(first).getByText(/Escalation/)).toBeInTheDocument();
    expect(within(second).queryByText(/Escalation/)).not.toBeInTheDocument();
  });

  it('shows the empty timeline state', async () => {
    setup();
    expect(await screen.findByText('No timeline entries yet.')).toBeInTheDocument();
  });

  it('adds a note, appends it and clears the form', async () => {
    const addNote = vi.fn().mockResolvedValue(entry({ id: 9, body: 'hello', author: 'ann' }));
    const client = setup({ addNote });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Note'), '  hello  ');
    await user.type(screen.getByLabelText('Author (optional)'), ' ann ');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByRole('listitem')).toHaveTextContent('hello');
    expect(addNote).toHaveBeenCalledWith(1, { body: 'hello', author: 'ann' });
    expect(screen.getByLabelText('Note')).toHaveValue('');
    expect(screen.getByLabelText('Author (optional)')).toHaveValue('');
    expect(client.getIncident).toHaveBeenCalledTimes(1);
    expect(client.listTimeline).toHaveBeenCalledTimes(1);
  });

  it('omits author when blank and disables the button while submitting', async () => {
    let resolve: (e: TimelineEntry) => void = () => {};
    const addNote = vi.fn().mockReturnValue(new Promise<TimelineEntry>((r) => (resolve = r)));
    setup({ addNote });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Note'), 'x');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(screen.getByRole('button', { name: 'Add note' })).toBeDisabled();
    expect(addNote).toHaveBeenCalledWith(1, { body: 'x' });
    resolve(entry({ body: 'x' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add note' })).toBeEnabled());
  });

  it('blocks a blank note client-side', async () => {
    const addNote = vi.fn();
    setup({ addNote });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Note'), '   ');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Note cannot be empty');
    expect(addNote).not.toHaveBeenCalled();
  });

  it('shows the API error and keeps the text on failure', async () => {
    setup({ addNote: vi.fn().mockRejectedValue(new ApiError(400, 'body too long')) });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Note'), 'keep me');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('body too long');
    expect(screen.getByLabelText('Note')).toHaveValue('keep me');
    expect(screen.getByRole('button', { name: 'Add note' })).toBeEnabled();
  });

  it('note textarea has maxLength 2000', async () => {
    setup();
    const textarea = await screen.findByLabelText('Note');
    expect(textarea).toHaveAttribute('maxLength', '2000');
  });

  it('note counter shows 2000 characters remaining when empty', async () => {
    setup();
    await screen.findByLabelText('Note');
    expect(screen.getByText('2000 characters remaining')).toBeInTheDocument();
  });

  it('note counter updates as text is typed', async () => {
    setup();
    const user = userEvent.setup();
    const textarea = await screen.findByLabelText('Note');
    await user.type(textarea, 'hello');
    expect(screen.getByText('1995 characters remaining')).toBeInTheDocument();
  });

  it('note counter aria-live is off when above 100 remaining', async () => {
    setup();
    const textarea = await screen.findByLabelText('Note');
    const counter = screen.getByText('2000 characters remaining');
    expect(counter).toHaveAttribute('aria-live', 'off');
  });

  it('note textarea has aria-describedby pointing to counter', async () => {
    setup();
    const textarea = await screen.findByLabelText('Note');
    expect(textarea).toHaveAttribute('aria-describedby', 'note-count');
  });

  it('note counter resets after successful submit', async () => {
    const addNote = vi.fn().mockResolvedValue(entry({ id: 9, body: 'hello' }));
    setup({ addNote });
    const user = userEvent.setup();
    const textarea = await screen.findByLabelText('Note');
    await user.type(textarea, 'hello');
    expect(screen.getByText('1995 characters remaining')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText('2000 characters remaining')).toBeInTheDocument();
  });

  it('shows not-found on API 404', async () => {
    setup({ getIncident: vi.fn().mockRejectedValue(new ApiError(404, 'Incident not found')) });
    expect(await screen.findByRole('heading', { name: 'Incident not found' })).toBeInTheDocument();
  });

  it('shows not-found for a non-numeric id without calling the API', async () => {
    const client = setup({}, '/incidents/abc');
    expect(await screen.findByRole('heading', { name: 'Incident not found' })).toBeInTheDocument();
    expect(client.getIncident).not.toHaveBeenCalled();
    expect(client.listServices).not.toHaveBeenCalled();
    expect(client.listTimeline).not.toHaveBeenCalled();
  });

  it('shows a generic error', async () => {
    setup({ getIncident: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('shows "Not escalated." when there are no escalations', async () => {
    setup();
    expect(await screen.findByText('Not escalated.')).toBeInTheDocument();
    expect(screen.queryByTestId('escalations')).toBeNull();
  });

  it('lists escalations in order', async () => {
    const a = escalation({ id: 1, created_at: '2026-01-01T10:15:00.000Z' });
    const b = escalation({ id: 2, from_name: 'Grace', to_name: 'Linus', created_at: '2026-01-01T10:30:00.000Z' });
    setup({ listEscalations: vi.fn().mockResolvedValue([a, b]) });
    const items = within(await screen.findByTestId('escalations')).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(`${formatTime(a.created_at, browserTimeZone())} · Ada → Grace`);
    expect(items[1]).toHaveTextContent(`${formatTime(b.created_at, browserTimeZone())} · Grace → Linus`);
    expect(screen.queryByText('Not escalated.')).toBeNull();
  });

  it('shows the error state when escalations fail to load', async () => {
    setup({ listEscalations: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('treats a 404 from the timeline as a generic error', async () => {
    setup({ listTimeline: vi.fn().mockRejectedValue(new ApiError(404, 'gone')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('gone');
  });

  it('shows Retry button on error and re-attempts the failed query', async () => {
    const getIncident = vi.fn().mockRejectedValueOnce(new Error('server error')).mockResolvedValueOnce(makeIncident());
    setup({ getIncident });
    expect(await screen.findByRole('alert')).toHaveTextContent('server error');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Something broke' })).toBeInTheDocument();
    expect(getIncident).toHaveBeenCalledTimes(2);
  });

  it('preserves the previous filter in the back link', async () => {
    setup({}, { pathname: '/incidents/1', state: { from: '?status=resolved' } });
    expect(await screen.findByRole('link', { name: 'Back to incidents' })).toHaveAttribute(
      'href',
      '/incidents?status=resolved',
    );
  });

  it('falls back to the plain list in the back link', async () => {
    setup();
    expect(await screen.findByRole('link', { name: 'Back to incidents' })).toHaveAttribute('href', '/incidents');
  });

  describe('transition buttons', () => {
    const btn = (n: string) => screen.queryByRole('button', { name: n });

    it.each([
      ['triggered SEV1', { status: 'triggered', severity: 'SEV1' }, true, false, false],
      ['triggered SEV4', { status: 'triggered', severity: 'SEV4' }, true, true, false],
      ['acknowledged', { status: 'acknowledged' }, false, true, false],
      ['resolved', { status: 'resolved' }, false, false, true],
    ] as const)('visibility: %s', async (_n, inc, ack, res, reopen) => {
      setup({ getIncident: vi.fn().mockResolvedValue(makeIncident(inc)) });
      await screen.findByRole('heading', { name: 'Something broke' });
      expect(Boolean(btn('Acknowledge'))).toBe(ack);
      expect(Boolean(btn('Resolve'))).toBe(res);
      expect(Boolean(btn('Reopen'))).toBe(reopen);
    });

    it('acknowledges: disables while pending, updates status, refetches timeline', async () => {
      let done: (i: ReturnType<typeof makeIncident>) => void = () => {};
      const acknowledgeIncident = vi.fn().mockReturnValue(new Promise((r) => (done = r)));
      const client = setup({ acknowledgeIncident });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Acknowledge' }));
      expect(acknowledgeIncident).toHaveBeenCalledWith(1);
      expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeDisabled();
      done(makeIncident({ status: 'acknowledged', acknowledged_at: '2026-01-01T10:10:00.000Z' }));
      expect(await screen.findByText('acknowledged')).toBeInTheDocument();
      expect(btn('Acknowledge')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
      expect(client.listTimeline).toHaveBeenCalledTimes(2);
      expect(client.listEscalations).toHaveBeenCalledTimes(2);
    });

    it('resolves an acknowledged incident', async () => {
      let done: (i: ReturnType<typeof makeIncident>) => void = () => {};
      const resolveIncident = vi.fn().mockReturnValue(new Promise((r) => (done = r)));
      const client = setup({
        getIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'acknowledged' })),
        resolveIncident,
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Resolve' }));
      expect(resolveIncident).toHaveBeenCalledWith(1);
      expect(screen.getByRole('button', { name: 'Resolve' })).toBeDisabled();
      done(makeIncident({ status: 'resolved', resolved_at: '2026-01-01T11:00:00.000Z' }));
      expect(await screen.findByText('resolved')).toBeInTheDocument();
      expect(btn('Resolve')).not.toBeInTheDocument();
      expect(client.listTimeline).toHaveBeenCalledTimes(2);
      expect(client.listEscalations).toHaveBeenCalledTimes(2);
    });

    it('sends a typed note with acknowledge and clears the field', async () => {
      const acknowledgeIncident = vi.fn().mockResolvedValue(makeIncident({ status: 'acknowledged' }));
      setup({ acknowledgeIncident });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Note (optional)'), '  on it  ');
      await user.click(screen.getByRole('button', { name: 'Acknowledge' }));
      expect(acknowledgeIncident).toHaveBeenCalledWith(1, { note: 'on it' });
      await waitFor(() => expect(screen.queryByLabelText('Note (optional)')).not.toBeInTheDocument());
    });

    it('sends no note when the field is only whitespace', async () => {
      const acknowledgeIncident = vi.fn().mockResolvedValue(makeIncident({ status: 'acknowledged' }));
      setup({ acknowledgeIncident });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Note (optional)'), '   ');
      await user.click(screen.getByRole('button', { name: 'Acknowledge' }));
      expect(acknowledgeIncident).toHaveBeenCalledWith(1);
    });

    it('keeps the typed note when acknowledge fails', async () => {
      const acknowledgeIncident = vi.fn().mockRejectedValue(new ApiError(400, 'invalid request'));
      setup({ acknowledgeIncident });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Note (optional)'), 'keep me');
      await user.click(screen.getByRole('button', { name: 'Acknowledge' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('invalid request');
      expect(screen.getByLabelText('Note (optional)')).toHaveValue('keep me');
    });

    it('on 409 shows the message, refetches and reflects the true status', async () => {
      const getIncident = vi
        .fn()
        .mockResolvedValueOnce(makeIncident())
        .mockResolvedValue(makeIncident({ status: 'acknowledged' }));
      const acknowledgeIncident = vi.fn().mockRejectedValue(new ApiError(409, 'incident already acknowledged'));
      const client = setup({ getIncident, acknowledgeIncident });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Acknowledge' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('incident already acknowledged');
      await waitFor(() => expect(btn('Acknowledge')).not.toBeInTheDocument());
      expect(getIncident).toHaveBeenCalledTimes(2);
      expect(client.listTimeline).toHaveBeenCalledTimes(2);
      expect(client.listEscalations).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
    });

    it('reopens a resolved incident', async () => {
      let done: (i: ReturnType<typeof makeIncident>) => void = () => {};
      const reopenIncident = vi.fn().mockReturnValue(new Promise((r) => (done = r)));
      const client = setup({
        getIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'resolved', resolved_at: '2026-01-01T11:00:00.000Z' })),
        reopenIncident,
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Reopen' }));
      expect(reopenIncident).toHaveBeenCalledWith(1);
      expect(screen.getByRole('button', { name: 'Reopen' })).toBeDisabled();
      done(makeIncident({ status: 'triggered', resolved_at: null }));
      expect(await screen.findByText('triggered')).toBeInTheDocument();
      expect(btn('Reopen')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeEnabled();
      expect(client.listTimeline).toHaveBeenCalledTimes(2);
      expect(client.listEscalations).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['resolved', 'SEV1', true],
    ['resolved', 'SEV2', true],
    ['resolved', 'SEV3', false],
    ['resolved', 'SEV4', false],
    ['triggered', 'SEV1', false],
    ['acknowledged', 'SEV2', false],
  ] as const)('postmortem link for %s %s: %s', async (status, severity, shown) => {
    setup({ getIncident: vi.fn().mockResolvedValue(makeIncident({ status, severity })) });
    await screen.findByRole('heading', { name: 'Something broke' });
    const link = screen.queryByRole('link', { name: 'Postmortem' });
    if (shown) expect(link).toHaveAttribute('href', '/incidents/1/postmortem');
    else expect(link).not.toBeInTheDocument();
  });

  it.each(['triggered', 'resolved'] as const)('links to the Markdown export for a %s incident', async (status) => {
    setup({ getIncident: vi.fn().mockResolvedValue(makeIncident({ status })) });
    await screen.findByRole('heading', { name: 'Something broke' });
    const link = screen.getByRole('link', { name: 'Download Markdown' });
    expect(link).toHaveAttribute('href', '/api/incidents/1/export?format=md');
    expect(link).toHaveAttribute('download');
  });

  it('re-renders timestamps when the time zone is changed', async () => {
    const client = makeFakeClient({
      getIncident: vi.fn().mockResolvedValue(makeIncident({ created_at: '2026-07-01T10:00:00.000Z' })),
      listServices: vi.fn().mockResolvedValue([makeService()]),
      listTimeline: vi.fn().mockResolvedValue([]),
      listEscalations: vi.fn().mockResolvedValue([]),
    });
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
<ApiProvider client={client}>
        <TimeZoneProvider>
          <TimeZoneSelect />
          <MemoryRouter initialEntries={['/incidents/1']}>
            <Routes>
              <Route path="/incidents/:id" element={<IncidentDetailPage />} />
            </Routes>
          </MemoryRouter>
        </TimeZoneProvider>
      </ApiProvider>
</QueryClientProvider>,
    );
    await screen.findByText('Created');
    await userEvent.selectOptions(screen.getByLabelText('Time zone'), 'UTC');
    expect(screen.getByText(formatTime('2026-07-01T10:00:00.000Z', 'UTC'))).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Time zone'), 'Europe/Berlin');
    expect(screen.getByText(formatTime('2026-07-01T10:00:00.000Z', 'Europe/Berlin'))).toBeInTheDocument();
  });
});
