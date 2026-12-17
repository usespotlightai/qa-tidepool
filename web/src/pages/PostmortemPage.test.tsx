import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import { browserTimeZone, formatTime } from '../format';
import { makeTestQueryClient, makeFakeClient, makeActionItem, makeIncident, makePostmortem } from '../test-utils';
import { PostmortemPage } from './PostmortemPage';

const resolved = () => makeIncident({ status: 'resolved', severity: 'SEV1' });
const none = () => vi.fn().mockRejectedValue(new ApiError(404, 'postmortem not found'));

function setup(overrides: Partial<ApiClient> = {}, route = '/incidents/1/postmortem') {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(resolved()),
    getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem()),
    ...overrides,
  });
  render(
    <QueryClientProvider client={makeTestQueryClient()}>
<ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/incidents/:id/postmortem" element={<PostmortemPage />} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>
</QueryClientProvider>,
  );
  return client;
}

const button = (name: string) => screen.findByRole('button', { name });

describe('PostmortemPage', () => {
  it('shows loading first', () => {
    setup({ getIncident: vi.fn().mockReturnValue(new Promise(() => {})) });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('shows not found for an unknown or invalid incident', async () => {
    setup({ getIncident: vi.fn().mockRejectedValue(new ApiError(404, 'nope')) });
    expect(await screen.findByRole('heading', { name: 'Incident not found' })).toBeInTheDocument();
  });

  it('shows not found for an invalid id', async () => {
    setup({}, '/incidents/abc/postmortem');
    expect(await screen.findByRole('heading', { name: 'Incident not found' })).toBeInTheDocument();
  });

  it('shows a non-404 load error', async () => {
    setup({ getIncidentPostmortem: vi.fn().mockRejectedValue(new ApiError(500, 'boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('shows Retry button on error and re-attempts the failed query', async () => {
    const getIncidentPostmortem = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, 'server error'))
      .mockResolvedValueOnce(makePostmortem());
    setup({ getIncidentPostmortem });
    expect(await screen.findByRole('alert')).toHaveTextContent('server error');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Summary')).toBeInTheDocument();
    expect(getIncidentPostmortem).toHaveBeenCalledTimes(2);
  });

  describe('no postmortem yet', () => {
    it('creates one and shows the draft form', async () => {
      const createPostmortem = vi.fn().mockResolvedValue(makePostmortem());
      setup({ getIncidentPostmortem: none(), createPostmortem });
      await userEvent.setup().click(await button('Create postmortem'));
      expect(createPostmortem).toHaveBeenCalledWith(1);
      expect(await screen.findByLabelText('Summary')).toBeInTheDocument();
      expect(screen.getByText('first entry')).toBeInTheDocument();
    });

    it('shows the API message when create fails', async () => {
      setup({
        getIncidentPostmortem: none(),
        createPostmortem: vi.fn().mockRejectedValue(new ApiError(409, 'postmortem already exists')),
      });
      await userEvent.setup().click(await button('Create postmortem'));
      expect(await screen.findByRole('alert')).toHaveTextContent('postmortem already exists');
    });

    it.each([
      ['unresolved SEV1', makeIncident({ status: 'acknowledged', severity: 'SEV1' })],
      ['resolved SEV3', makeIncident({ status: 'resolved', severity: 'SEV3' })],
    ])('shows that none applies for %s', async (_name, incident) => {
      setup({ getIncident: vi.fn().mockResolvedValue(incident), getIncidentPostmortem: none() });
      expect(await screen.findByText('No postmortem applies to this incident.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create postmortem' })).not.toBeInTheDocument();
    });
  });

  describe('draft', () => {
    it('renders fields, timeline and the right buttons', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ summary: 'S', impact: 'I', root_cause: 'R' })) });
      expect(await screen.findByLabelText('Summary')).toHaveValue('S');
      expect(screen.getByLabelText('Impact')).toHaveValue('I');
      expect(screen.getByLabelText('Root cause')).toHaveValue('R');
      expect(screen.getByText('first entry')).toBeInTheDocument();
      expect(screen.getByText(new RegExp(formatTime('2026-01-01T10:00:00.000Z', browserTimeZone())))).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Submit for review' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Return to draft' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to incident' })).toHaveAttribute('href', '/incidents/1');
    });

    it('saves the edited values', async () => {
      const updatePostmortem = vi.fn().mockResolvedValue(makePostmortem({ summary: 'new' }));
      setup({ updatePostmortem });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Summary'), 'new');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(updatePostmortem).toHaveBeenCalledWith(10, { summary: 'new', impact: '', root_cause: '' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    });

    it('shows a save failure', async () => {
      setup({ updatePostmortem: vi.fn().mockRejectedValue(new ApiError(500, 'save broke')) });
      await userEvent.setup().click(await button('Save'));
      expect(await screen.findByRole('alert')).toHaveTextContent('save broke');
    });

    it('saves first, then submits, then offers Return and Publish', async () => {
      const calls: string[] = [];
      const updatePostmortem = vi.fn().mockImplementation(async () => {
        calls.push('update');
        return makePostmortem();
      });
      const submitPostmortem = vi.fn().mockImplementation(async () => {
        calls.push('submit');
        return makePostmortem({ state: 'in_review' });
      });
      setup({ updatePostmortem, submitPostmortem });
      await userEvent.setup().click(await button('Submit for review'));
      expect(await button('Return to draft')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument();
      expect(calls).toEqual(['update', 'submit']);
      expect(submitPostmortem).toHaveBeenCalledWith(10);
    });

    it('shows the API 400 on submit', async () => {
      const submitPostmortem = vi.fn().mockRejectedValue(new ApiError(400, 'missing required fields: summary, impact'));
      setup({ updatePostmortem: vi.fn().mockResolvedValue(makePostmortem()), submitPostmortem });
      await userEvent.setup().click(await button('Submit for review'));
      expect(await screen.findByRole('alert')).toHaveTextContent('missing required fields: summary, impact');
    });

    it('does not submit when the pre-save fails', async () => {
      const submitPostmortem = vi.fn();
      setup({ updatePostmortem: vi.fn().mockRejectedValue(new ApiError(400, 'invalid request')), submitPostmortem });
      await userEvent.setup().click(await button('Submit for review'));
      expect(await screen.findByRole('alert')).toHaveTextContent('invalid request');
      expect(submitPostmortem).not.toHaveBeenCalled();
    });
  });

  describe('character limit', () => {
    const fields = [
      ['Summary', 'summary-count'],
      ['Impact', 'impact-count'],
      ['Root cause', 'root_cause-count'],
    ] as const;
    const counter = (id: string) => document.getElementById(id);

    it.each(fields)('caps %s at 10000 characters and describes it with its counter', async (label, id) => {
      setup();
      const field = await screen.findByLabelText(label);
      expect(field).toHaveAttribute('maxLength', '10000');
      expect(field).toHaveAttribute('aria-describedby', id);
      expect(field).toHaveAccessibleDescription('10000 characters remaining');
    });

    it.each(fields)('counts down as the user types in %s', async (label, id) => {
      setup();
      await userEvent.setup().type(await screen.findByLabelText(label), 'hello');
      expect(counter(id)).toHaveTextContent('9995 characters remaining');
    });

    it('starts from the saved text', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ summary: 'abc', impact: '', root_cause: 'x'.repeat(9950) })) });
      await screen.findByLabelText('Summary');
      expect(counter('summary-count')).toHaveTextContent('9997 characters remaining');
      expect(counter('impact-count')).toHaveTextContent('10000 characters remaining');
      expect(counter('root_cause-count')).toHaveTextContent('50 characters remaining');
    });

    it.each(fields)('truncates a paste into %s at the cap', async (label, id) => {
      setup();
      const user = userEvent.setup();
      await user.click(await screen.findByLabelText(label));
      await user.paste('y'.repeat(10005));
      expect(screen.getByLabelText(label)).toHaveValue('y'.repeat(10000));
      expect(counter(id)).toHaveTextContent('0 characters remaining');
    });

    it('announces the count only near the cap', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ summary: 'x'.repeat(9900), impact: 'x'.repeat(9899) })) });
      await screen.findByLabelText('Summary');
      expect(counter('summary-count')).toHaveAttribute('aria-live', 'polite');
      expect(counter('impact-count')).toHaveAttribute('aria-live', 'off');
    });

    it('shows the server value after a save', async () => {
      const updatePostmortem = vi.fn().mockResolvedValue(makePostmortem({ summary: 'trimmed' }));
      setup({ updatePostmortem });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Summary'), '  trimmed  ');
      expect(counter('summary-count')).toHaveTextContent('9989 characters remaining');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(counter('summary-count')).toHaveTextContent('9993 characters remaining'));
    });

    it('has no counter on a published postmortem', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state: 'published', published_at: '2026-01-02T09:00:00.000Z' })) });
      await screen.findByText(/^Published /);
      expect(screen.queryByText(/characters remaining/)).not.toBeInTheDocument();
    });
  });

  describe('in review', () => {
    const inReview = () => vi.fn().mockResolvedValue(makePostmortem({ state: 'in_review', summary: 'S', impact: 'I', root_cause: 'R' }));

    it('returns to draft', async () => {
      const returnPostmortem = vi.fn().mockResolvedValue(makePostmortem());
      setup({ getIncidentPostmortem: inReview(), returnPostmortem });
      await userEvent.setup().click(await button('Return to draft'));
      expect(returnPostmortem).toHaveBeenCalledWith(10);
      expect(await button('Submit for review')).toBeInTheDocument();
    });

    it('keeps fields editable and publishes after saving', async () => {
      const updatePostmortem = vi.fn().mockResolvedValue(makePostmortem({ state: 'in_review' }));
      const publishPostmortem = vi.fn().mockResolvedValue(makePostmortem({ state: 'published', summary: 'S', published_at: '2026-01-02T09:00:00.000Z' }));
      setup({ getIncidentPostmortem: inReview(), updatePostmortem, publishPostmortem });
      await userEvent.setup().click(await button('Publish'));
      expect(await screen.findByText(`Published ${formatTime('2026-01-02T09:00:00.000Z', browserTimeZone())}`)).toBeInTheDocument();
      expect(updatePostmortem).toHaveBeenCalledWith(10, { summary: 'S', impact: 'I', root_cause: 'R' });
      expect(publishPostmortem).toHaveBeenCalledWith(10);
    });

    it('shows a 409 and refetches the postmortem', async () => {
      const getIncidentPostmortem = vi
        .fn()
        .mockResolvedValueOnce(makePostmortem({ state: 'in_review' }))
        .mockResolvedValue(makePostmortem({ state: 'published', published_at: '2026-01-02T09:00:00.000Z' }));
      setup({
        getIncidentPostmortem,
        updatePostmortem: vi.fn().mockRejectedValue(new ApiError(409, 'postmortem is published')),
      });
      await userEvent.setup().click(await button('Publish'));
      expect(await screen.findByText(/^Published /)).toBeInTheDocument();
      expect(getIncidentPostmortem).toHaveBeenCalledTimes(2);
    });

    it('keeps the 409 message visible after refetch', async () => {
      setup({
        getIncidentPostmortem: inReview(),
        returnPostmortem: vi.fn().mockRejectedValue(new ApiError(409, 'postmortem is not in review')),
      });
      await userEvent.setup().click(await button('Return to draft'));
      expect(await screen.findByRole('alert')).toHaveTextContent('postmortem is not in review');
    });
  });

  describe('published', () => {
    it('is read-only and shows the published date', async () => {
      setup({
        getIncidentPostmortem: vi.fn().mockResolvedValue(
          makePostmortem({ state: 'published', summary: 'Sum', impact: 'Imp', root_cause: 'Cause', published_at: '2026-01-02T09:00:00.000Z' }),
        ),
      });
      expect(await screen.findByText(`Published ${formatTime('2026-01-02T09:00:00.000Z', browserTimeZone())}`)).toBeInTheDocument();
      expect(screen.getByText('Sum')).toBeInTheDocument();
      expect(screen.getByText('Imp')).toBeInTheDocument();
      expect(screen.getByText('Cause')).toBeInTheDocument();
      expect(screen.getByText('first entry')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add action item' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to incident' })).toBeInTheDocument();
    });
  });

  describe('action items', () => {
    const items = () => [
      makeActionItem({ id: 1, title: 'Add alert', owner_email: 'ada@example.com', due_date: '2026-12-01' }),
      makeActionItem({ id: 2, title: 'Fix runbook', owner_email: 'bob@example.com', due_date: '2026-11-01', overdue: true }),
      makeActionItem({ id: 3, title: 'Old task', status: 'done' }),
    ];

    it('lists owner, due date and status on a published postmortem', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state: 'published', action_items: items() })) });
      expect(await screen.findByRole('heading', { name: 'Action items' })).toBeInTheDocument();
      const row = screen.getByRole('row', { name: /Add alert/ });
      expect(row).toHaveTextContent('ada@example.com');
      expect(row).toHaveTextContent('2026-12-01');
      expect(row).toHaveTextContent('open');
      expect(screen.getByRole('row', { name: /Old task/ })).toHaveTextContent('done');
    });

    it('lists them on a draft too', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ action_items: items() })) });
      expect(await screen.findByRole('row', { name: /Fix runbook/ })).toBeInTheDocument();
    });

    it('marks only overdue items', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ action_items: items() })) });
      expect(await screen.findByRole('row', { name: /Fix runbook/ })).toHaveTextContent('Overdue');
      expect(screen.getByRole('row', { name: /Add alert/ })).not.toHaveTextContent('Overdue');
      expect(screen.getByRole('row', { name: /Old task/ })).not.toHaveTextContent('Overdue');
    });

    it('says so when there are none', async () => {
      setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ action_items: [] })) });
      expect(await screen.findByText('No action items.')).toBeInTheDocument();
    });

    it('keeps the list after Save', async () => {
      const updatePostmortem = vi.fn().mockResolvedValue(makePostmortem({ summary: 'new' }));
      setup({ updatePostmortem, getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ action_items: items() })) });
      await userEvent.setup().click(await button('Save'));
      await waitFor(() => expect(updatePostmortem).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      expect(screen.getByRole('row', { name: /Add alert/ })).toBeInTheDocument();
    });

    describe('delete', () => {
      const load = (extra: Partial<ApiClient> = {}, state: 'draft' | 'published' = 'draft') =>
        setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state, action_items: items() })), ...extra });
      const del = (name: string) => screen.findByRole('button', { name: `Delete action item ${name}` });

      it('does nothing when the confirm is cancelled', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        const deleteActionItem = vi.fn().mockResolvedValue(undefined);
        load({ deleteActionItem });
        await userEvent.setup().click(await del('Add alert'));
        expect(confirm).toHaveBeenCalled();
        expect(deleteActionItem).not.toHaveBeenCalled();
        expect(screen.getByRole('row', { name: /Add alert/ })).toBeInTheDocument();
        confirm.mockRestore();
      });

      it('deletes the item and keeps the others, on a published postmortem too', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        const deleteActionItem = vi.fn().mockResolvedValue(undefined);
        load({ deleteActionItem }, 'published');
        await userEvent.setup().click(await del('Add alert'));
        await waitFor(() => expect(screen.queryByRole('row', { name: /Add alert/ })).not.toBeInTheDocument());
        expect(deleteActionItem).toHaveBeenCalledWith(1);
        expect(screen.getByRole('row', { name: /Fix runbook/ })).toBeInTheDocument();
        confirm.mockRestore();
      });

      it('drops the row without an alert on 404', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        load({ deleteActionItem: vi.fn().mockRejectedValue(new ApiError(404, 'gone')) });
        await userEvent.setup().click(await del('Add alert'));
        await waitFor(() => expect(screen.queryByRole('row', { name: /Add alert/ })).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        confirm.mockRestore();
      });

      it('keeps the row and shows the error on another failure', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        load({ deleteActionItem: vi.fn().mockRejectedValue(new ApiError(500, 'boom')) });
        await userEvent.setup().click(await del('Add alert'));
        expect(await screen.findByRole('alert')).toHaveTextContent('boom');
        expect(screen.getByRole('row', { name: /Add alert/ })).toBeInTheDocument();
        confirm.mockRestore();
      });

      it('keeps the item gone after Save', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        const updatePostmortem = vi.fn().mockResolvedValue(makePostmortem({ summary: 'new' }));
        load({ updatePostmortem, deleteActionItem: vi.fn().mockResolvedValue(undefined) });
        const user = userEvent.setup();
        await user.click(await del('Add alert'));
        await waitFor(() => expect(screen.queryByRole('row', { name: /Add alert/ })).not.toBeInTheDocument());
        await user.click(await button('Save'));
        await waitFor(() => expect(updatePostmortem).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
        expect(screen.queryByRole('row', { name: /Add alert/ })).not.toBeInTheDocument();
        confirm.mockRestore();
      });
    });

    describe('status', () => {
      const load = (extra: Partial<ApiClient> = {}, state: 'draft' | 'published' = 'draft') =>
        setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state, action_items: items() })), ...extra });

      it('marks an open item done, on a published postmortem too', async () => {
        const updateActionItem = vi.fn().mockResolvedValue(makeActionItem({ id: 1, title: 'Add alert', status: 'done' }));
        load({ updateActionItem }, 'published');
        await userEvent.setup().click(await button('Mark done: Add alert'));
        expect(updateActionItem).toHaveBeenCalledWith(1, { status: 'done' });
        expect(await button('Reopen: Add alert')).toBeEnabled();
        expect(screen.queryByRole('button', { name: 'Mark done: Add alert' })).not.toBeInTheDocument();
      });

      it('reopens a done item', async () => {
        const updateActionItem = vi.fn().mockResolvedValue(makeActionItem({ id: 3, title: 'Old task', status: 'open' }));
        load({ updateActionItem });
        await userEvent.setup().click(await button('Reopen: Old task'));
        expect(updateActionItem).toHaveBeenCalledWith(3, { status: 'open' });
        expect(await button('Mark done: Old task')).toBeInTheDocument();
      });

      it('follows the overdue flag in the response', async () => {
        const updateActionItem = vi
          .fn()
          .mockResolvedValue(makeActionItem({ id: 2, title: 'Fix runbook', status: 'done', overdue: false }));
        load({ updateActionItem });
        const row = await screen.findByRole('row', { name: /Fix runbook/ });
        expect(row).toHaveTextContent('Overdue');
        await userEvent.setup().click(await button('Mark done: Fix runbook'));
        await waitFor(() => expect(screen.getByRole('row', { name: /Fix runbook/ })).not.toHaveTextContent('Overdue'));
      });

      it('keeps the row and shows the error on failure', async () => {
        load({ updateActionItem: vi.fn().mockRejectedValue(new ApiError(500, 'boom')) });
        await userEvent.setup().click(await button('Mark done: Add alert'));
        expect(await screen.findByRole('alert')).toHaveTextContent('boom');
        expect(await button('Mark done: Add alert')).toBeEnabled();
      });

      it('drops the row without an alert on 404', async () => {
        load({ updateActionItem: vi.fn().mockRejectedValue(new ApiError(404, 'gone')) });
        await userEvent.setup().click(await button('Mark done: Add alert'));
        await waitFor(() => expect(screen.queryByRole('row', { name: /Add alert/ })).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });

      it('disables the buttons while pending', async () => {
        load({ updateActionItem: vi.fn().mockReturnValue(new Promise(() => {})) });
        await userEvent.setup().click(await button('Mark done: Add alert'));
        expect(screen.getByRole('button', { name: 'Mark done: Add alert' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Delete action item Add alert' })).toBeDisabled();
      });

      it('keeps unsaved summary text', async () => {
        load({ updateActionItem: vi.fn().mockResolvedValue(makeActionItem({ id: 1, title: 'Add alert', status: 'done' })) });
        const user = userEvent.setup();
        const summary = await screen.findByLabelText('Summary');
        await user.clear(summary);
        await user.type(summary, 'unsaved');
        await user.click(await button('Mark done: Add alert'));
        await button('Reopen: Add alert');
        expect(screen.getByLabelText('Summary')).toHaveValue('unsaved');
      });
    });

    describe('create', () => {
      const load = (extra: Partial<ApiClient> = {}, state: 'draft' | 'published' = 'draft') =>
        setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state, action_items: items() })), ...extra });

      it('fills the form, submits, and shows the new item without reload', async () => {
        const newItem = makeActionItem({ id: 4, title: 'New task', owner_email: 'charlie@example.com', due_date: '2026-12-15' });
        const createActionItem = vi.fn().mockResolvedValue(newItem);
        load({ createActionItem });
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), 'New task');
        await user.type(screen.getByLabelText('Owner email'), 'charlie@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-12-15');
        await user.click(screen.getByRole('button', { name: 'Add action item' }));
        await waitFor(() => expect(createActionItem).toHaveBeenCalledWith(10, { title: 'New task', owner_email: 'charlie@example.com', due_date: '2026-12-15' }));
        expect(screen.getByRole('row', { name: /New task/ })).toBeInTheDocument();
        expect(screen.getByLabelText('Title')).toHaveValue('');
        expect(screen.getByLabelText('Owner email')).toHaveValue('');
        expect(screen.getByLabelText('Due date')).toHaveValue('');
      });

      it('shows the form for draft, in_review and published states', async () => {
        for (const state of ['draft', 'in_review', 'published'] as const) {
          setup({ getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ state })) });
          expect(await screen.findByRole('button', { name: 'Add action item' })).toBeInTheDocument();
        }
      });

      it('shows an API error (400) and keeps input, adds no row', async () => {
        const createActionItem = vi.fn().mockRejectedValue(new ApiError(400, 'title is required'));
        load({ createActionItem });
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), 'Task');
        await user.type(screen.getByLabelText('Owner email'), 'alice@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-12-20');
        await user.click(screen.getByRole('button', { name: 'Add action item' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('title is required');
        expect(screen.getByLabelText('Title')).toHaveValue('Task');
        expect(screen.queryByRole('row', { name: /Task/ })).not.toBeInTheDocument();
      });

      it('shows a 429 error', async () => {
        const createActionItem = vi.fn().mockRejectedValue(new ApiError(429, 'too many requests'));
        load({ createActionItem });
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), 'Task');
        await user.type(screen.getByLabelText('Owner email'), 'alice@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-12-20');
        await user.click(screen.getByRole('button', { name: 'Add action item' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('too many requests');
      });

      it('does not call API when fields are empty', async () => {
        const createActionItem = vi.fn();
        load({ createActionItem });
        const btn = await screen.findByRole('button', { name: 'Add action item' });
        expect(btn).toBeDisabled();
        expect(createActionItem).not.toHaveBeenCalled();
      });

      it('disables submit button while request is pending', async () => {
        const createActionItem = vi.fn().mockReturnValue(new Promise(() => {}));
        load({ createActionItem });
        const user = userEvent.setup();
        const btn = await screen.findByRole('button', { name: 'Add action item' });
        await user.type(screen.getByLabelText('Title'), 'Task');
        await user.type(screen.getByLabelText('Owner email'), 'alice@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-12-20');
        expect(btn).toBeEnabled();
        await user.click(btn);
        expect(btn).toBeDisabled();
        expect(screen.getByLabelText('Title')).toBeDisabled();
        expect(screen.getByLabelText('Owner email')).toBeDisabled();
        expect(screen.getByLabelText('Due date')).toBeDisabled();
      });

      it('sorts new item by due_date then id', async () => {
        const newItem = makeActionItem({ id: 100, title: 'Very old', owner_email: 'eve@example.com', due_date: '2026-10-01' });
        const createActionItem = vi.fn().mockResolvedValue(newItem);
        load({ createActionItem });
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), 'Very old');
        await user.type(screen.getByLabelText('Owner email'), 'eve@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-10-01');
        await user.click(screen.getByRole('button', { name: 'Add action item' }));
        await waitFor(() => expect(screen.getByRole('row', { name: /Very old/ })).toBeInTheDocument());
        const rows = screen.getAllByRole('row');
        expect(rows[1]).toHaveTextContent('Very old');
        expect(rows[2]).toHaveTextContent('Fix runbook');
        expect(rows[3]).toHaveTextContent('Add alert');
      });

      it('trims the title before sending', async () => {
        const newItem = makeActionItem({ id: 4, title: 'Trimmed', owner_email: 'alice@example.com', due_date: '2026-12-20' });
        const createActionItem = vi.fn().mockResolvedValue(newItem);
        load({ createActionItem });
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), '  Trimmed  ');
        await user.type(screen.getByLabelText('Owner email'), 'alice@example.com');
        await user.type(screen.getByLabelText('Due date'), '2026-12-20');
        await user.click(screen.getByRole('button', { name: 'Add action item' }));
        await waitFor(() => expect(createActionItem).toHaveBeenCalledWith(10, { title: 'Trimmed', owner_email: 'alice@example.com', due_date: '2026-12-20' }));
      });
    });
  });
});
