import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import { browserTimeZone, formatTime } from '../format';
import { makeTestQueryClient, makeFakeClient, makeIncident, makePostmortem } from '../test-utils';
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
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to incident' })).toBeInTheDocument();
    });
  });
});
