import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError, incidentExportMarkdownUrl, type NoteInput, type PublicUpdateInput } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { PUBLIC_UPDATE_STATUSES, type Escalation, type Incident, type PublicIncidentStatus, type PublicUpdate, type Service, type TimelineEntry } from '../api/types';
import { AsyncView, toAsyncState, type AsyncState } from '../components/AsyncView';
import { IncidentEditForm } from '../components/IncidentEditForm';
import { SeverityBadge, StatusBadge, TagChips } from '../components/Badges';
import { CharCounter } from '../components/CharCounter';
import { formatDuration, formatIncidentSummary, formatTime, secondsBetween } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { availableActions, postmortemApplies, type TransitionAction } from '../transitions';
import { useDocumentTitle } from '../useDocumentTitle';

// A <dt>/<dd> pair for a duration, or nothing when there is none to show.
function DurationItem({ label, seconds }: { label: string; seconds: number | null }) {
  if (seconds === null) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>{formatDuration(seconds)}</dd>
    </>
  );
}

type Loaded =
  | { kind: 'not-found' }
  | { kind: 'ok'; incident: Incident; service: Service | undefined; timeline: TimelineEntry[]; escalations: Escalation[] };

function parseId(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

function backTarget(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'from' in state && typeof state.from === 'string') {
    return `/incidents${state.from}`;
  }
  return '/incidents';
}

function NotFound({ backTo }: { backTo: string }) {
  return (
    <section>
      <h1>Incident not found</h1>
      <Link to={backTo}>Back to incidents</Link>
    </section>
  );
}

function combine(
  id: number | undefined,
  incident: UseQueryResult<Incident | null>,
  services: UseQueryResult<Service[]>,
  timeline: UseQueryResult<TimelineEntry[]>,
  escalations: UseQueryResult<Escalation[]>,
): AsyncState<Loaded> {
  if (id === undefined) return { status: 'success', data: { kind: 'not-found' } };
  const failed = [incident, services, timeline, escalations].find((q) => q.isError && q.data === undefined);
  if (failed) {
    const failedQueries = [incident, services, timeline, escalations].filter((q) => q.isError && q.data === undefined);
    return {
      status: 'error',
      error: failed.error instanceof Error ? failed.error.message : String(failed.error),
      retry: () => failedQueries.forEach((q) => void q.refetch()),
    };
  }
  if (incident.isPending || services.isPending || timeline.isPending || escalations.isPending) return { status: 'loading' };
  if (incident.data === null || incident.data === undefined) return { status: 'success', data: { kind: 'not-found' } };
  return {
    status: 'success',
    data: {
      kind: 'ok',
      incident: incident.data,
      service: services.data?.find((s) => s.id === incident.data?.service_id),
      timeline: timeline.data ?? [],
      escalations: escalations.data ?? [],
    },
  };
}

export function IncidentDetailPage() {
  const api = useApi();
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  useDocumentTitle(id === undefined ? 'Incident' : `Incident #${id}`);
  const backTo = backTarget(useLocation().state);

  const incident = useQuery({
    queryKey: queryKeys.incidents.detail(id ?? 0),
    queryFn: () =>
      api.getIncident(id ?? 0).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }),
    enabled: id !== undefined,
  });
  const services = useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices(), enabled: id !== undefined });
  const timeline = useQuery({
    queryKey: queryKeys.incidents.timeline(id ?? 0),
    queryFn: () => api.listTimeline(id ?? 0),
    enabled: id !== undefined,
  });
  const escalations = useQuery({
    queryKey: queryKeys.incidents.escalations(id ?? 0),
    queryFn: () => api.listEscalations(id ?? 0),
    enabled: id !== undefined,
  });

  const loaded = combine(id, incident, services, timeline, escalations);

  return (
    <AsyncView state={loaded} isEmpty={() => false} emptyText="">
      {(data) =>
        data.kind === 'not-found' || id === undefined ? (
          <NotFound backTo={backTo} />
        ) : (
          <IncidentDetail
            key={id}
            id={id}
            incident={data.incident}
            service={data.service}
            timeline={data.timeline}
            escalations={data.escalations}
            backTo={backTo}
          />
        )
      }
    </AsyncView>
  );
}

const MAX_WATCHERS = 20;

function parseWatchers(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

function WatchersSection({ id, incident }: { id: number; incident: Incident }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const watchers = incident.watchers ?? [];
  const [text, setText] = useState(watchers.join('\n'));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (list: string[]) => api.setIncidentWatchers(id, list),
    // The response is the updated incident; write it rather than refetching.
    onSuccess: (updated) => queryClient.setQueryData(queryKeys.incidents.detail(id), updated),
  });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const list = parseWatchers(text);
    const distinct = new Set(list.map((w) => w.toLowerCase()));
    if (distinct.size > MAX_WATCHERS) {
      setError(`At most ${MAX_WATCHERS} watchers`);
      return;
    }
    setError(null);
    try {
      const updated = await save.mutateAsync(list);
      setText((updated.watchers ?? []).join('\n'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <h2>Watchers</h2>
      {watchers.length === 0 ? (
        <p>No watchers.</p>
      ) : (
        <ul data-testid="watchers">
          {watchers.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <form noValidate onSubmit={onSubmit}>
        <label>
          Watchers, one email per line
          <textarea value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={save.isPending}>
          Save watchers
        </button>
      </form>
    </>
  );
}

function TagsSection({ id, incident }: { id: number; incident: Incident }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const saved = incident.tags;
  const [draft, setDraft] = useState<string[]>(saved);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (list: string[]) => api.setIncidentTags(id, list),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.incidents.detail(id), updated);
      // The save adds a timeline note, and list rows show tags.
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.timeline(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() });
    },
  });
  const unchanged = draft.length === saved.length && draft.every((t, i) => t === saved[i]);

  // Not lower-cased: the API's own validation message should explain a bad tag.
  function onAdd() {
    const tag = text.trim();
    if (tag !== '' && !draft.includes(tag)) setDraft([...draft, tag]);
    setText('');
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await save.mutateAsync(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <form noValidate onSubmit={onSubmit}>
      <h2>Edit tags</h2>
      {draft.length > 0 && (
        <ul className="tags" aria-label="Draft tags">
          {draft.map((t) => (
            <li key={t} className="badge tag">
              {t}{' '}
              <button type="button" aria-label={`Remove tag ${t}`} onClick={() => setDraft(draft.filter((d) => d !== t))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <label>
        New tag
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onAdd();
            }
          }}
        />
      </label>{' '}
      <button type="button" onClick={onAdd}>
        Add tag
      </button>
      <p>Lowercase a-z 0-9 : _ -, 1-40 characters each, at most 10 tags.</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={save.isPending || unchanged}>
        Save tags
      </button>
    </form>
  );
}

// The API's RESPONDER_MAX; web does not import API code.
const RESPONDER_MAX_LENGTH = 100;

function ResponderSection({ id, incident }: { id: number; incident: Incident }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(incident.responder ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (responder: string | null) => api.updateIncident(id, { responder }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.incidents.detail(id), updated);
      // List rows show the responder. The API adds no timeline entry for a responder change, so the timeline stays.
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() });
    },
  });

  async function submit(responder: string | null) {
    setError(null);
    try {
      await save.mutateAsync(responder);
    } catch (err) {
      // The API's 400 is the only check on the name, so show its first issue as is.
      if (err instanceof ApiError) setError(err.issues[0]?.message ?? err.message);
      else setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <p>Responder: {incident.responder ?? 'Unassigned'}</p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit(name.trim());
        }}
      >
        <label>
          Responder name
          <input value={name} maxLength={RESPONDER_MAX_LENGTH} onChange={(e) => setName(e.target.value)} />
        </label>{' '}
        <button type="submit" disabled={save.isPending}>
          Set responder
        </button>
        {incident.responder != null && (
          <>
            {' '}
            <button type="button" disabled={save.isPending} onClick={() => void submit(null)}>
              Unassign
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </>
  );
}

function OwnerSection({ id, incident }: { id: number; incident: Incident }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const owned = incident.owner_name != null && incident.owner_email != null;
  const [name, setName] = useState(incident.owner_name ?? '');
  const [email, setEmail] = useState(incident.owner_email ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (owner: { name: string; email: string } | null) => api.setIncidentOwner(id, owner),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.incidents.detail(id), updated);
      // The change adds a timeline note, and list rows show the owner.
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.timeline(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() });
    },
  });

  async function submit(owner: { name: string; email: string } | null) {
    setError(null);
    try {
      await save.mutateAsync(owner);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <p>
        Owner:{' '}
        {owned ? (
          <>
            {incident.owner_name} (<a href={`mailto:${incident.owner_email}`}>{incident.owner_email}</a>)
          </>
        ) : (
          'Unowned'
        )}
      </p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ name, email });
        }}
      >
        <label>
          Owner name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>{' '}
        <label>
          Owner email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>{' '}
        <button type="submit" disabled={save.isPending}>
          Set owner
        </button>
        {owned && (
          <>
            {' '}
            <button type="button" disabled={save.isPending} onClick={() => void submit(null)}>
              Clear owner
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </>
  );
}

const MAX_PUBLIC_UPDATE_LENGTH = 280;
const MAX_NOTE_LENGTH = 2000;

function PublicUpdatesSection({ id }: { id: number }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { tz } = useTimeZone();
  const updates = useQuery({ queryKey: queryKeys.incidents.publicUpdates(id), queryFn: () => api.listPublicUpdates(id) });
  const [chosen, setChosen] = useState<PublicIncidentStatus | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Until the person picks one, follow the latest update's status (the list is newest first).
  const status = chosen ?? updates.data?.[0]?.status ?? 'investigating';
  const post = useMutation({
    mutationFn: (input: PublicUpdateInput) => api.addPublicUpdate(id, input),
    onSuccess: (row) => {
      queryClient.setQueryData<PublicUpdate[]>(queryKeys.incidents.publicUpdates(id), (prev) => (prev ? [row, ...prev] : [row]));
      // The public status page reads these updates.
      return queryClient.invalidateQueries({ queryKey: queryKeys.public.all });
    },
  });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed === '') {
      setError('Message cannot be empty');
      return;
    }
    setError(null);
    try {
      await post.mutateAsync({ status, message: trimmed });
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <h2>Public updates</h2>
      {updates.isError ? (
        <p role="alert">Could not load public updates</p>
      ) : updates.isPending ? (
        <p>Loading public updates…</p>
      ) : updates.data.length === 0 ? (
        <p>No public updates yet.</p>
      ) : (
        <ol data-testid="public-updates">
          {updates.data.map((u) => (
            <li key={u.id}>
              {formatTime(u.created_at, tz)} · <strong>{u.status}</strong> · {u.message}
            </li>
          ))}
        </ol>
      )}
      <form noValidate onSubmit={onSubmit}>
        <label>
          Public update status
          <select value={status} onChange={(e) => setChosen(e.target.value as PublicIncidentStatus)}>
            {PUBLIC_UPDATE_STATUSES.map((s) => (
              <option key={s} value={s}>
                Mark {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Public update message
          <textarea maxLength={MAX_PUBLIC_UPDATE_LENGTH} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={post.isPending}>
          Post public update
        </button>
      </form>
    </>
  );
}

interface DetailProps {
  id: number;
  incident: Incident;
  service: Service | undefined;
  timeline: TimelineEntry[];
  escalations: Escalation[];
  backTo: string;
}

function CopySummaryButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    let next: 'copied' | 'failed' = 'copied';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = 'failed';
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2000);
  }
  return (
    <>
      <button type="button" onClick={copy}>Copy summary</button>
      <span role="status">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : ''}</span>
    </>
  );
}

function IncidentDetail({ id, incident, service, timeline, escalations, backTo }: DetailProps) {
  const { tz } = useTimeZone();
  const api = useApi();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [notesOnly, setNotesOnly] = useState(false);
  const [body, setBody] = useState('');
  const [author, setAuthor] = useState('');
  const [ackNote, setAckNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const visibleTimeline = notesOnly ? timeline.filter((t) => t.kind === 'note') : timeline;

  // The API does not yet write a status_change entry on transitions (follow-up API task);
  // we invalidate the timeline anyway so the entry shows up once it does.
  const transition = useMutation({
    mutationFn: ({ action, note }: { action: TransitionAction; note?: string }) => {
      if (action === 'acknowledge') return note ? api.acknowledgeIncident(id, { note }) : api.acknowledgeIncident(id);
      if (action === 'reopen') return note ? api.reopenIncident(id, { note }) : api.reopenIncident(id);
      return api.resolveIncident(id);
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.incidents.detail(id), updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.timeline(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.escalations(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.slo.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.public.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.services.all }),
      ]);
    },
    onError: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.detail(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.timeline(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.incidents.escalations(id) }),
      ]),
  });
  const pending = transition.isPending;

  const addNote = useMutation({
    mutationFn: (input: NoteInput) => api.addNote(id, input),
    // The API returns the new entry, so append it rather than refetching the whole timeline.
    onSuccess: (entry) =>
      queryClient.setQueryData<TimelineEntry[]>(queryKeys.incidents.timeline(id), (prev) => (prev ? [...prev, entry] : [entry])),
  });
  const submitting = addNote.isPending;

  async function run(action: TransitionAction) {
    setActionError(null);
    try {
      const note = action === 'acknowledge' ? ackNote.trim() : '';
      await transition.mutateAsync({ action, note: note || undefined });
      setAckNote('');
      const stale = [queryKeys.incidents.timeline(id), queryKeys.incidents.escalations(id)].some(
        (key) => queryClient.getQueryState(key)?.status === 'error',
      );
      if (stale) setActionError('Status updated, but the timeline or escalations could not be refreshed');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = body.trim();
    if (trimmed === '') {
      setFormError('Note cannot be empty');
      return;
    }
    const trimmedAuthor = author.trim();
    setFormError(null);
    try {
      await addNote.mutateAsync(trimmedAuthor ? { body: trimmed, author: trimmedAuthor } : { body: trimmed });
      setBody('');
      setAuthor('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section>
      <p>
        <Link to={backTo}>Back to incidents</Link>
      </p>
      {editing ? (
        <IncidentEditForm key={`${incident.title}\n${incident.severity}`} incident={incident} onClose={() => setEditing(false)} />
      ) : (
        <>
          <h1>{incident.title}</h1>
          <p>
            <SeverityBadge severity={incident.severity} /> <StatusBadge status={incident.status} />
            {' '}
            <button type="button" onClick={() => setEditing(true)}>Edit</button>
            {' '}
            <CopySummaryButton
              text={formatIncidentSummary(
                incident,
                service ? service.name : `Service #${incident.service_id}`,
                `${window.location.origin}/incidents/${incident.id}`,
                tz,
              )}
            />
          </p>
          <TagChips tags={incident.tags} />
        </>
      )}
      <TagsSection key={incident.tags.join(',')} id={id} incident={incident} />
      <p>
        Service:{' '}
        <Link to={`/services/${incident.service_id}`}>{service ? service.name : `Service #${incident.service_id}`}</Link>
        {service ? ` (${service.owner_team})` : null}
      </p>
      {/* Prefixed: sibling sections key on tags and watchers, which can be '' or a bare name too. */}
      <ResponderSection key={`responder:${incident.responder ?? ''}`} id={id} incident={incident} />
      <OwnerSection key={`${incident.owner_name}\n${incident.owner_email}`} id={id} incident={incident} />
      <WatchersSection key={(incident.watchers ?? []).join('\n')} id={id} incident={incident} />
      <h2>Escalations</h2>
      {escalations.length === 0 ? (
        <p>Not escalated.</p>
      ) : (
        <ol data-testid="escalations">
          {escalations.map((e) => (
            <li key={e.id}>
              {formatTime(e.created_at, tz)} · {e.from_name} → {e.to_name}
            </li>
          ))}
        </ol>
      )}
      <dl>
        <dt>Created</dt>
        <dd>{formatTime(incident.created_at, tz)}</dd>
        {incident.acknowledged_at && (
          <>
            <dt>Acknowledged</dt>
            <dd>{formatTime(incident.acknowledged_at, tz)}{incident.acknowledged_by && ` by ${incident.acknowledged_by}`}</dd>
            <DurationItem label="Acknowledged after" seconds={secondsBetween(incident.created_at, incident.acknowledged_at)} />
          </>
        )}
        {incident.resolved_at && (
          <>
            <dt>Resolved</dt>
            <dd>{formatTime(incident.resolved_at, tz)}{incident.resolved_by && ` by ${incident.resolved_by}`}</dd>
            <DurationItem label="Resolved after" seconds={secondsBetween(incident.created_at, incident.resolved_at)} />
          </>
        )}
      </dl>
      <div data-testid="incident-actions">
        {availableActions(incident.status, incident.severity).includes('acknowledge') && (
          <label>
            Note (optional)
            <textarea value={ackNote} maxLength={1000} onChange={(e) => setAckNote(e.target.value)} disabled={pending} />
          </label>
        )}
        {availableActions(incident.status, incident.severity).map((action) => {
          const labels: Record<TransitionAction, string> = { acknowledge: 'Acknowledge', resolve: 'Resolve', reopen: 'Reopen' };
          return (
            <button key={action} type="button" disabled={pending} onClick={() => void run(action)}>
              {labels[action]}
            </button>
          );
        })}
        {actionError && <p role="alert">{actionError}</p>}
        {postmortemApplies(incident.status, incident.severity) && <Link to={`/incidents/${id}/postmortem`}>Postmortem</Link>}
        <a href={incidentExportMarkdownUrl(incident.id)} download>
          Download Markdown
        </a>
      </div>

      <h2>Timeline</h2>
      {timeline.length === 0 ? (
        <p>No timeline entries yet.</p>
      ) : (
        <>
          <label>
            <input type="checkbox" checked={notesOnly} onChange={(e) => setNotesOnly(e.target.checked)} />
            Notes only
          </label>
          {visibleTimeline.length === 0 ? (
            <p>No notes yet.</p>
          ) : (
            <ol className="timeline">
              {visibleTimeline.map((t) => (
                <li key={t.id} data-kind={t.kind} className={`timeline-entry timeline-${t.kind}`}>
                  <div className="timeline-meta">
                    {formatTime(t.created_at, tz)} · {t.author ?? 'system'}
                    {t.kind === 'status_change' && <span className="badge"> Status change</span>}
                    {t.kind === 'escalation' && <span className="badge"> Escalation</span>}
                    {t.kind === 'notification' && <span className="badge"> Notification</span>}
                  </div>
                  <div>{t.body}</div>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      <PublicUpdatesSection id={id} />

      <form className="note-form" noValidate onSubmit={onSubmit}>
        <label>
          Note
          <textarea required value={body} onChange={(e) => setBody(e.target.value)} maxLength={MAX_NOTE_LENGTH} aria-describedby="note-count" />
        </label>
        <CharCounter id="note-count" length={body.length} max={MAX_NOTE_LENGTH} />
        <label>
          Author (optional)
          <input value={author} onChange={(e) => setAuthor(e.target.value)} />
        </label>
        {formError && <p role="alert">{formError}</p>}
        <button type="submit" disabled={submitting}>
          Add note
        </button>
      </form>
    </section>
  );
}
