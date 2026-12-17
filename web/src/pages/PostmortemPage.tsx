import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import type { ActionItem, ActionItemStatus, Incident, Postmortem } from '../api/types';
import { AsyncView, type AsyncState } from '../components/AsyncView';
import { CharCounter } from '../components/CharCounter';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { postmortemApplies } from '../transitions';
import { useDocumentTitle } from '../useDocumentTitle';

// Mirrors SUMMARY_MAX in api/src/domain/postmortem.ts, which caps summary, impact and root_cause.
const POSTMORTEM_FIELD_MAX = 10000;

type Loaded =
  | { kind: 'not-found' }
  | { kind: 'ok'; incident: Incident; postmortem: Postmortem | null };

function parseId(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

function isStatus(err: unknown, status: number): boolean {
  return err instanceof ApiError && err.status === status;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function nullOn404(err: unknown): null {
  if (isStatus(err, 404)) return null;
  throw err;
}

function combine(
  id: number | undefined,
  incident: UseQueryResult<Incident | null>,
  postmortem: UseQueryResult<Postmortem | null>,
): AsyncState<Loaded> {
  if (id === undefined) return { status: 'success', data: { kind: 'not-found' } };
  const failed = [incident, postmortem].find((q) => q.isError);
  if (failed) {
    const failedQueries = [incident, postmortem].filter((q) => q.isError);
    return {
      status: 'error',
      error: errText(failed.error),
      retry: () => failedQueries.forEach((q) => void q.refetch()),
    };
  }
  if (incident.isPending || postmortem.isPending) return { status: 'loading' };
  if (incident.data === null || incident.data === undefined) return { status: 'success', data: { kind: 'not-found' } };
  return { status: 'success', data: { kind: 'ok', incident: incident.data, postmortem: postmortem.data ?? null } };
}

function BackLink({ id }: { id: number }) {
  return (
    <p>
      <Link to={`/incidents/${id}`}>Back to incident</Link>
    </p>
  );
}

export function PostmortemPage() {
  const api = useApi();
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  useDocumentTitle(id === undefined ? 'Postmortem' : `Postmortem · Incident #${id}`);

  const incident = useQuery({
    queryKey: queryKeys.incidents.detail(id ?? 0),
    queryFn: () => api.getIncident(id ?? 0).catch(nullOn404),
    enabled: id !== undefined,
  });
  const postmortem = useQuery({
    queryKey: queryKeys.postmortems.byIncident(id ?? 0),
    queryFn: () => api.getIncidentPostmortem(id ?? 0).catch(nullOn404),
    enabled: id !== undefined,
  });

  const loaded = combine(id, incident, postmortem);

  return (
    <AsyncView state={loaded} isEmpty={() => false} emptyText="">
      {(data) =>
        data.kind === 'not-found' || id === undefined ? (
          <section>
            <h1>Incident not found</h1>
            <Link to="/incidents">Back to incidents</Link>
          </section>
        ) : (
          <PostmortemView key={id} id={id} incident={data.incident} postmortem={data.postmortem} />
        )
      }
    </AsyncView>
  );
}

interface ViewProps {
  id: number;
  incident: Incident;
  postmortem: Postmortem | null;
}

interface ActionItemsProps {
  items: ActionItem[];
  onDelete: (item: ActionItem) => void;
  onSetStatus: (item: ActionItem, status: ActionItemStatus) => void;
  pendingId: number | null;
  error: string | null;
  onAdd?: (item: ActionItem) => void;
  addPending?: boolean;
  addError?: string | null;
}

interface AddActionItemFormProps {
  postmortemId: number;
  onCreated: (item: ActionItem) => void;
}

function AddActionItemForm({ postmortemId, onCreated }: AddActionItemFormProps) {
  const api = useApi();
  const [title, setTitle] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle || !ownerEmail || !dueDate) return;

    setPending(true);
    setError(null);
    try {
      const item = await api.createActionItem(postmortemId, {
        title: trimmedTitle,
        owner_email: ownerEmail,
        due_date: dueDate,
      });
      onCreated(item);
      setTitle('');
      setOwnerEmail('');
      setDueDate('');
    } catch (err) {
      setError(errText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div role="group">
      <h3>Add action item</h3>
      <form noValidate onSubmit={handleSubmit}>
        <label>
          Title
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            disabled={pending}
          />
        </label>
        <label>
          Owner email
          <input
            type="email"
            value={ownerEmail}
            onChange={(e) => setOwnerEmail(e.target.value)}
            disabled={pending}
          />
        </label>
        <label>
          Due date
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            disabled={pending}
          />
        </label>
        <button type="submit" disabled={pending || !title.trim() || !ownerEmail || !dueDate}>
          Add action item
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function ActionItems({ items, onDelete, onSetStatus, pendingId, error, onAdd, addPending, addError }: ActionItemsProps) {
  return (
    <>
      <h2>Action items</h2>
      {items.length === 0 ? (
        <p>No action items.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Title</th>
              <th>Owner</th>
              <th>Due date</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td>{i.title}</td>
                <td>{i.owner_email}</td>
                <td>{i.due_date}</td>
                <td>
                  {i.status}
                  {i.overdue && (
                    <>
                      {' '}
                      <span className="overdue-label">Overdue</span>
                    </>
                  )}
                </td>
                <td>
                  {i.status === 'open' && (
                    <button
                      type="button"
                      aria-label={`Mark done: ${i.title}`}
                      disabled={pendingId === i.id}
                      onClick={() => onSetStatus(i, 'done')}
                    >
                      Mark done
                    </button>
                  )}
                  {i.status === 'done' && (
                    <button
                      type="button"
                      aria-label={`Reopen: ${i.title}`}
                      disabled={pendingId === i.id}
                      onClick={() => onSetStatus(i, 'open')}
                    >
                      Reopen
                    </button>
                  )}{' '}
                  <button
                    type="button"
                    aria-label={`Delete action item ${i.title}`}
                    disabled={pendingId === i.id}
                    onClick={() => onDelete(i)}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function PostmortemView({ id, incident, postmortem }: ViewProps) {
  const { tz } = useTimeZone();
  const api = useApi();
  const queryClient = useQueryClient();
  const [summary, setSummary] = useState(postmortem?.summary ?? '');
  const [impact, setImpact] = useState(postmortem?.impact ?? '');
  const [rootCause, setRootCause] = useState(postmortem?.root_cause ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  function adopt(pm: Postmortem) {
    // Mutation responses carry no action items, so keep the ones already loaded.
    const next = pm.action_items ? pm : { ...pm, action_items: postmortem?.action_items };
    queryClient.setQueryData(queryKeys.postmortems.byIncident(id), next);
    void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.detail(id) });
    setSummary(pm.summary);
    setImpact(pm.impact);
    setRootCause(pm.root_cause);
  }

  async function run(action: () => Promise<Postmortem>) {
    setPending(true);
    setError(null);
    try {
      adopt(await action());
    } catch (err) {
      setError(errText(err));
      if (isStatus(err, 409)) {
        // state moved on elsewhere: resync so the buttons match the server
        try {
          adopt(await api.getIncidentPostmortem(id));
        } catch {
          // keep the original error shown
        }
      }
    } finally {
      setPending(false);
    }
  }

  async function deleteItem(item: ActionItem) {
    if (!window.confirm(`Delete action item "${item.title}"?`)) return;
    setPendingId(item.id);
    setRowError(null);
    try {
      await api.deleteActionItem(item.id);
    } catch (err) {
      // 404: someone else already deleted it, which is the end state wanted
      if (!isStatus(err, 404)) {
        setRowError(errText(err));
        setPendingId(null);
        return;
      }
    }
    queryClient.setQueryData(queryKeys.postmortems.byIncident(id), {
      ...postmortem,
      action_items: (postmortem?.action_items ?? []).filter((a) => a.id !== item.id),
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.actionItems.all });
    setPendingId(null);
  }

  async function setItemStatus(item: ActionItem, status: ActionItemStatus) {
    setPendingId(item.id);
    setRowError(null);
    try {
      const updated = await api.updateActionItem(item.id, { status });
      const current = queryClient.getQueryData<Postmortem>(queryKeys.postmortems.byIncident(id));
      if (current) {
        queryClient.setQueryData(queryKeys.postmortems.byIncident(id), {
          ...current,
          action_items: (current.action_items ?? []).map((a) => (a.id === item.id ? updated : a)),
        });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.actionItems.all });
    } catch (err) {
      if (isStatus(err, 404)) {
        // deleted elsewhere: drop the row, as deleteItem does
        const current = queryClient.getQueryData<Postmortem>(queryKeys.postmortems.byIncident(id));
        if (current) {
          queryClient.setQueryData(queryKeys.postmortems.byIncident(id), {
            ...current,
            action_items: (current.action_items ?? []).filter((a) => a.id !== item.id),
          });
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.actionItems.all });
      } else {
        setRowError(errText(err));
      }
    } finally {
      setPendingId(null);
    }
  }

  function addItem(item: ActionItem) {
    const current = queryClient.getQueryData<Postmortem>(queryKeys.postmortems.byIncident(id));
    if (!current) return;
    const items = [...(current.action_items ?? []), item].sort((a, b) => {
      const dateCompare = a.due_date.localeCompare(b.due_date);
      return dateCompare !== 0 ? dateCompare : a.id - b.id;
    });
    queryClient.setQueryData(queryKeys.postmortems.byIncident(id), { ...current, action_items: items });
    void queryClient.invalidateQueries({ queryKey: queryKeys.actionItems.all });
  }

  const edits = { summary, impact, root_cause: rootCause };

  // The API validates against the saved row, so unsaved edits are saved first.
  const saveThen = (pm: Postmortem, next: (pmId: number) => Promise<Postmortem>) => () =>
    run(async () => {
      await api.updatePostmortem(pm.id, edits);
      return next(pm.id);
    });

  if (postmortem === null) {
    return (
      <section>
        <BackLink id={id} />
        <h1>Postmortem</h1>
        {postmortemApplies(incident.status, incident.severity) ? (
          <>
            <button type="button" disabled={pending} onClick={() => void run(() => api.createPostmortem(id))}>
              Create postmortem
            </button>
            {error && <p role="alert">{error}</p>}
          </>
        ) : (
          <p>No postmortem applies to this incident.</p>
        )}
      </section>
    );
  }

  const timeline = (
    <ol className="timeline" data-testid="postmortem-timeline">
      {postmortem.timeline.map((t, i) => (
        <li key={i} data-kind={t.kind} className={`timeline-entry timeline-${t.kind}`}>
          <div className="timeline-meta">
            {formatTime(t.at, tz)} · {t.kind}
          </div>
          <div>{t.text}</div>
        </li>
      ))}
    </ol>
  );

  if (postmortem.state === 'published') {
    return (
      <section>
        <BackLink id={id} />
        <h1>Postmortem</h1>
        {postmortem.published_at && <p>Published {formatTime(postmortem.published_at, tz)}</p>}
        <h2>Summary</h2>
        <p>{postmortem.summary}</p>
        <h2>Impact</h2>
        <p>{postmortem.impact}</p>
        <h2>Root cause</h2>
        <p>{postmortem.root_cause}</p>
        <h2>Timeline</h2>
        {timeline}
        <ActionItems items={postmortem.action_items ?? []} onDelete={(i) => void deleteItem(i)} onSetStatus={(i, st) => void setItemStatus(i, st)} pendingId={pendingId} error={rowError} />
        <AddActionItemForm postmortemId={postmortem.id} onCreated={addItem} />
      </section>
    );
  }

  const pm = postmortem;
  return (
    <section>
      <BackLink id={id} />
      <h1>Postmortem</h1>
      <p>{pm.state === 'draft' ? 'Draft' : 'In review'}</p>
      <form noValidate onSubmit={(e) => e.preventDefault()}>
        <label>
          Summary
          <textarea
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={POSTMORTEM_FIELD_MAX}
            aria-describedby="summary-count"
          />
        </label>
        <CharCounter id="summary-count" length={summary.length} max={POSTMORTEM_FIELD_MAX} />
        <label>
          Impact
          <textarea
            value={impact}
            onChange={(e) => setImpact(e.target.value)}
            maxLength={POSTMORTEM_FIELD_MAX}
            aria-describedby="impact-count"
          />
        </label>
        <CharCounter id="impact-count" length={impact.length} max={POSTMORTEM_FIELD_MAX} />
        <label>
          Root cause
          <textarea
            value={rootCause}
            onChange={(e) => setRootCause(e.target.value)}
            maxLength={POSTMORTEM_FIELD_MAX}
            aria-describedby="root_cause-count"
          />
        </label>
        <CharCounter id="root_cause-count" length={rootCause.length} max={POSTMORTEM_FIELD_MAX} />
        <h2>Timeline</h2>
        {timeline}
        <ActionItems items={pm.action_items ?? []} onDelete={(i) => void deleteItem(i)} onSetStatus={(i, st) => void setItemStatus(i, st)} pendingId={pendingId} error={rowError} />
        {error && <p role="alert">{error}</p>}
        <button type="button" disabled={pending} onClick={() => void run(() => api.updatePostmortem(pm.id, edits))}>
          Save
        </button>
        {pm.state === 'draft' && (
          <button type="button" disabled={pending} onClick={() => void saveThen(pm, api.submitPostmortem)()}>
            Submit for review
          </button>
        )}
        {pm.state === 'in_review' && (
          <>
            <button type="button" disabled={pending} onClick={() => void run(() => api.returnPostmortem(pm.id))}>
              Return to draft
            </button>
            <button type="button" disabled={pending} onClick={() => void saveThen(pm, api.publishPostmortem)()}>
              Publish
            </button>
          </>
        )}
      </form>
      <AddActionItemForm postmortemId={pm.id} onCreated={addItem} />
    </section>
  );
}
