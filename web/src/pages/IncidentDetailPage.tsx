import { useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { Escalation, Incident, Service, TimelineEntry } from '../api/types';
import { AsyncView } from '../components/AsyncView';
import { SeverityBadge, StatusBadge } from '../components/Badges';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { availableActions, postmortemApplies, type TransitionAction } from '../transitions';
import { useAsync } from '../useAsync';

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

export function IncidentDetailPage() {
  const api = useApi();
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  const backTo = backTarget(useLocation().state);

  const loaded = useAsync<Loaded>(async () => {
    if (id === undefined) return { kind: 'not-found' };
    const [incident, services, timeline, escalations] = await Promise.all([
      api.getIncident(id).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }),
      api.listServices(),
      api.listTimeline(id),
      api.listEscalations(id),
    ]);
    if (incident === null) return { kind: 'not-found' };
    return { kind: 'ok', incident, service: services.find((s) => s.id === incident.service_id), timeline, escalations };
  }, [api, id]);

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
            initialTimeline={data.timeline}
            initialEscalations={data.escalations}
            backTo={backTo}
          />
        )
      }
    </AsyncView>
  );
}

interface DetailProps {
  id: number;
  incident: Incident;
  service: Service | undefined;
  initialTimeline: TimelineEntry[];
  initialEscalations: Escalation[];
  backTo: string;
}

function IncidentDetail({ id, incident: initialIncident, service, initialTimeline, initialEscalations, backTo }: DetailProps) {
  const { tz } = useTimeZone();
  const api = useApi();
  const [incident, setIncident] = useState(initialIncident);
  const [timeline, setTimeline] = useState(initialTimeline);
  const [escalations, setEscalations] = useState(initialEscalations);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [author, setAuthor] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // The API does not yet write a status_change entry on transitions (follow-up API task);
  // we refetch anyway so the entry shows up once it does.
  async function refetchTimeline() {
    setTimeline(await api.listTimeline(id));
  }

  async function refetchEscalations() {
    setEscalations(await api.listEscalations(id));
  }

  async function run(action: TransitionAction) {
    setPending(true);
    setActionError(null);
    try {
      const updated = await (action === 'acknowledge' ? api.acknowledgeIncident(id) : api.resolveIncident(id));
      setIncident(updated);
      try {
        await Promise.all([refetchTimeline(), refetchEscalations()]);
      } catch {
        setActionError('Status updated, but the timeline or escalations could not be refreshed');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      try {
        setIncident(await api.getIncident(id));
        await Promise.all([refetchTimeline(), refetchEscalations()]);
      } catch {
        // keep the original error shown
      }
    } finally {
      setPending(false);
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
    setSubmitting(true);
    try {
      const entry = await api.addNote(id, trimmedAuthor ? { body: trimmed, author: trimmedAuthor } : { body: trimmed });
      setTimeline((prev) => [...prev, entry]);
      setBody('');
      setAuthor('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section>
      <p>
        <Link to={backTo}>Back to incidents</Link>
      </p>
      <h1>{incident.title}</h1>
      <p>
        <SeverityBadge severity={incident.severity} /> <StatusBadge status={incident.status} />
      </p>
      <p>
        Service: {service ? `${service.name} (${service.owner_team})` : `Service #${incident.service_id}`}
      </p>
      <p>Responder: {incident.responder ?? 'Unassigned'}</p>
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
            <dd>{formatTime(incident.acknowledged_at, tz)}</dd>
          </>
        )}
        {incident.resolved_at && (
          <>
            <dt>Resolved</dt>
            <dd>{formatTime(incident.resolved_at, tz)}</dd>
          </>
        )}
      </dl>
      <div data-testid="incident-actions">
        {availableActions(incident.status, incident.severity).map((action) => (
          <button key={action} type="button" disabled={pending} onClick={() => void run(action)}>
            {action === 'acknowledge' ? 'Acknowledge' : 'Resolve'}
          </button>
        ))}
        {actionError && <p role="alert">{actionError}</p>}
        {postmortemApplies(incident.status, incident.severity) && <Link to={`/incidents/${id}/postmortem`}>Postmortem</Link>}
      </div>

      <h2>Timeline</h2>
      {timeline.length === 0 ? (
        <p>No timeline entries yet.</p>
      ) : (
        <ol className="timeline">
          {timeline.map((t) => (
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

      <form className="note-form" noValidate onSubmit={onSubmit}>
        <label>
          Note
          <textarea required value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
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
