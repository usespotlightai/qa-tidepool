import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError, type IncidentFilters, type IncidentInput, type Page } from '../api/client';
import type { Incident, IncidentStatus, Service, Severity } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { SeverityBadge, StatusBadge, TagChips } from '../components/Badges';
import { CharCounter } from '../components/CharCounter';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { useDebouncedValue } from '../useDebouncedValue';
import { useDocumentTitle } from '../useDocumentTitle';

const STATUSES: readonly IncidentStatus[] = ['triggered', 'acknowledged', 'resolved'];
export const SEVERITIES: readonly Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const FILTER_KEYS = ['status', 'severity', 'service_id', 'owner', 'tag', 'include_old', 'unassigned', 'q'];
const INCIDENTS_POLL_MS = 30_000;

function parseStatus(value: string | null): IncidentStatus | undefined {
  return STATUSES.find((s) => s === value);
}

function parseSeverity(value: string | null): Severity | undefined {
  return SEVERITIES.find((s) => s === value);
}

function parseServiceId(value: string | null): number | undefined {
  if (value === null || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

function parseOwner(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseResponder(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseTag(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseOrder(value: string | null): 'asc' | undefined {
  return value === 'asc' ? 'asc' : undefined;
}

function parseDay(value: string | null): string | undefined {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? value : undefined;
}

interface OwnerOption {
  email: string;
  name: string;
}

const FIELDS = ['service_id', 'title', 'severity'] as const;
type Field = (typeof FIELDS)[number];
const TITLE_MAX = 200;

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return text === undefined ? null : (
    <p id={id} role="alert">
      {text}
    </p>
  );
}

// Responder comes from the rotation; force_severity and tags are left to the API and CLI.
function NewIncidentForm({ services }: { services: Service[] }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [serviceId, setServiceId] = useState('');
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<Severity>('SEV3');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const active = services.filter((s) => s.archived_at === null);

  const create = useMutation({
    mutationFn: (input: IncidentInput) => api.createIncident(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() });
      // Service open counts and the SLO report include the new incident.
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.slo.all });
    },
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const trimmed = title.trim();
    const next: Partial<Record<Field, string>> = {};
    if (serviceId === '') next.service_id = 'Choose a service';
    if (trimmed === '') next.title = 'Enter a title';
    setFieldErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      const created = await create.mutateAsync({ service_id: Number(serviceId), title: trimmed, severity });
      // A capped severity shows on the detail page as the SEV3 badge and a timeline note.
      navigate(`/incidents/${created.id}`, { state: { from: location.search } });
    } catch (err) {
      const issues: Partial<Record<Field, string>> = {};
      if (err instanceof ApiError) {
        for (const issue of err.issues) {
          const field = FIELDS.find((f) => f === issue.path[0]);
          if (field !== undefined && issues[field] === undefined) issues[field] = issue.message;
        }
      }
      setFieldErrors(issues);
      if (Object.keys(issues).length === 0) setFormError(err instanceof Error ? err.message : String(err));
    }
  }

  const describe = (f: Field) => (fieldErrors[f] !== undefined ? `new-incident-${f}-error` : undefined);

  return (
    <form id="new-incident-form" className="note-form" aria-labelledby="new-incident-heading" onSubmit={(e) => void submit(e)}>
      <h2 id="new-incident-heading">New incident</h2>
      <label>
        Service
        <select
          value={serviceId}
          onChange={(e) => setServiceId(e.target.value)}
          aria-invalid={fieldErrors.service_id !== undefined}
          aria-describedby={describe('service_id')}
        >
          <option value="">Select a service</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <FieldError id="new-incident-service_id-error" text={fieldErrors.service_id} />
      <label>
        Title
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={TITLE_MAX}
          aria-invalid={fieldErrors.title !== undefined}
          aria-describedby={[describe('title'), 'new-incident-title-count'].filter(Boolean).join(' ')}
        />
      </label>
      <CharCounter id="new-incident-title-count" length={title.length} max={TITLE_MAX} />
      <FieldError id="new-incident-title-error" text={fieldErrors.title} />
      <label>
        Severity
        <select
          value={severity}
          onChange={(e) => setSeverity(parseSeverity(e.target.value) ?? 'SEV3')}
          aria-invalid={fieldErrors.severity !== undefined}
          aria-describedby={describe('severity')}
        >
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <FieldError id="new-incident-severity-error" text={fieldErrors.severity} />
      {formError !== null && <p role="alert">{formError}</p>}
      <button type="submit" disabled={create.isPending}>
        {create.isPending ? 'Creating…' : 'Create incident'}
      </button>
    </form>
  );
}

export function IncidentsPage() {
  useDocumentTitle('Incidents');
  const { tz } = useTimeZone();
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const status = parseStatus(params.get('status'));
  const severity = parseSeverity(params.get('severity'));
  const serviceId = parseServiceId(params.get('service_id'));
  const owner = parseOwner(params.get('owner'));
  const responder = parseResponder(params.get('responder'));
  const tag = parseTag(params.get('tag'));
  const order = parseOrder(params.get('order'));
  const from = parseDay(params.get('from'));
  const to = parseDay(params.get('to'));
  // From and To are UTC days; To runs to the last millisecond of its day (created_before is inclusive).
  const rangeInvalid = from !== undefined && to !== undefined && from > to;
  const q = (params.get('q') ?? '').trim();
  const [text, setText] = useState(params.get('q') ?? '');
  const debouncedText = useDebouncedValue(text, 250).trim();
  const lastWritten = useRef(q);

  useEffect(() => {
    if (debouncedText === q) return;
    const next = new URLSearchParams(params);
    if (debouncedText) next.set('q', debouncedText);
    else next.delete('q');
    lastWritten.current = debouncedText;
    setParams(next, { replace: true });
    // Only a settled term writes the URL, so `params` and `q` are deliberately not dependencies.
  }, [debouncedText]);

  // A q that did not come from the effect above (back/forward, Clear filters) replaces the box text.
  useEffect(() => {
    if (q === lastWritten.current) return;
    lastWritten.current = q;
    setText(q);
  }, [q]);

  const filters: IncidentFilters = {};
  if (status) filters.status = status;
  if (severity) filters.severity = severity;
  if (serviceId !== undefined) filters.service_id = serviceId;
  if (owner) filters.owner = owner;
  if (responder) filters.responder = responder;
  if (tag) filters.tag = [tag];
  // The API rejects a q over TITLE_MAX characters (400), so a pasted URL's long term is not sent.
  if (q && q.length <= TITLE_MAX) filters.q = q;
  const includeOld = params.get('include_old') === 'true';
  if (includeOld) filters.include_old = true;
  // The API rejects responder together with unassigned, so a responder wins.
  const unassigned = params.get('unassigned') === 'true' && !responder;
  if (unassigned) filters.unassigned = true;
  if (order) filters.order = order;
  if (from) filters.created_after = `${from}T00:00:00.000Z`;
  if (to) filters.created_before = `${to}T23:59:59.999Z`;

  const hasActiveFilter = Object.keys(filters).some((k) => k !== 'order');

  const services = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));
  const incidents = toAsyncState(
    useQuery({ queryKey: queryKeys.incidents.page(filters), queryFn: () => api.listIncidentsPage(filters),
      enabled: !rangeInvalid,
      placeholderData: keepPreviousData,
      refetchInterval: INCIDENTS_POLL_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
    }),
  );

  // Pages after the first. Tied to the first page they continue, so a filter change (which
  // loads a new first page) discards them, and so does a response that arrives after it.
  const pageKey = JSON.stringify(queryKeys.incidents.page(filters));
  const [more, setMore] = useState<{ key: string; items: Incident[]; next: string | null } | undefined>();
  const [moreError, setMoreError] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [creating, setCreating] = useState(false);
  const firstPage = incidents.status === 'success' ? incidents.data : undefined;
  const continued = more?.key === pageKey ? more : undefined;
  const nextCursor = continued ? continued.next : (firstPage?.next_cursor ?? null);

  async function loadMore() {
    if (!firstPage || nextCursor === null || loadingMore) return;
    const capturedPageKey = pageKey;
    const capturedFirstPage = firstPage;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api.listIncidentsPage({ ...filters, cursor: nextCursor });
      setMore((prev) => {
        // Discard response if filters changed since the request was sent
        if (capturedPageKey !== pageKey) {
          return prev;
        }
        return {
          key: capturedPageKey,
          items: [...(prev?.key === capturedPageKey ? prev.items : capturedFirstPage.items), ...page.items],
          next: page.next_cursor,
        };
      });
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  }

  const serviceList = services.status === 'success' ? services.data : [];
  const serviceNames = useMemo(() => new Map(serviceList.map((s) => [s.id, s.name])), [serviceList]);

  const loaded = useMemo(() => {
    if (!continued) return firstPage?.items;
    // Merge fresh first page with appended pages, deduplicating by id
    if (!firstPage) return continued.items;
    const byId = new Map<number, Incident>();
    for (const item of firstPage.items) byId.set(item.id, item);
    for (const item of continued.items) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    return [...byId.values()];
  }, [continued, firstPage]);
  const ownerOptions = useMemo(() => {
    const byEmail = new Map<string, OwnerOption>();
    for (const i of loaded ?? []) {
      if (i.owner_email === null) continue;
      const key = i.owner_email.toLowerCase();
      if (!byEmail.has(key)) byEmail.set(key, { email: i.owner_email, name: i.owner_name ?? i.owner_email });
    }
    if (owner && !byEmail.has(owner.toLowerCase())) byEmail.set(owner.toLowerCase(), { email: owner, name: owner });
    return [...byEmail.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [loaded, owner]);
  const responderOptions = useMemo(() => {
    const byName = new Map<string, string>();
    for (const i of loaded ?? []) {
      if (i.responder === null) continue;
      const key = i.responder.toLowerCase();
      if (!byName.has(key)) byName.set(key, i.responder);
    }
    if (responder && !byName.has(responder.toLowerCase())) byName.set(responder.toLowerCase(), responder);
    return [...byName.values()].sort((a, b) => a.localeCompare(b));
  }, [loaded, responder]);
  const selectedResponder = responder
    ? (responderOptions.find((r) => r.toLowerCase() === responder.toLowerCase()) ?? '')
    : '';
  const tagOptions = useMemo(() => {
    const all = new Set<string>();
    for (const i of loaded ?? []) for (const t of i.tags) all.add(t);
    if (tag) all.add(tag);
    return [...all].sort();
  }, [loaded, tag]);

  const selectedOwner = owner ? (ownerOptions.find((o) => o.email.toLowerCase() === owner.toLowerCase())?.email ?? '') : '';

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    // responder and unassigned are mutually exclusive in the API (400).
    if (key === 'responder' && value !== '') next.delete('unassigned');
    if (key === 'unassigned' && value !== '') next.delete('responder');
    setParams(next);
  }

  function clearFilters() {
    const next = new URLSearchParams(params);
    for (const key of FILTER_KEYS) next.delete(key);
    setText('');
    setParams(next);
  }

  return (
    <section>
      <h1>Incidents</h1>
      <p>
        <button type="button" aria-expanded={creating} aria-controls={creating ? 'new-incident-form' : undefined} onClick={() => setCreating((open) => !open)}>
          New incident
        </button>
      </p>
      {creating && <NewIncidentForm services={serviceList} />}
      <div className="filters">
        <label>
          Search titles
          <input
            type="search"
            aria-label="Search incident titles"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={TITLE_MAX}
          />
        </label>
        <label>
          Status
          <select value={status ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Severity
          <select value={severity ?? ''} onChange={(e) => setFilter('severity', e.target.value)}>
            <option value="">All</option>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Service
          <select value={serviceId ?? ''} onChange={(e) => setFilter('service_id', e.target.value)}>
            <option value="">All</option>
            {serviceList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Owner
          <select value={selectedOwner} onChange={(e) => setFilter('owner', e.target.value)}>
            <option value="">All</option>
            {ownerOptions.map((o) => (
              <option key={o.email} value={o.email}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Responder
          <select value={selectedResponder} onChange={(e) => setFilter('responder', e.target.value)}>
            <option value="">All</option>
            {responderOptions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tag
          <select value={tag ?? ''} onChange={(e) => setFilter('tag', e.target.value)}>
            <option value="">All</option>
            {tagOptions.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={includeOld}
            onChange={(e) => setFilter('include_old', e.target.checked ? 'true' : '')}
          />
          Show older
        </label>
        <label>
          <input
            type="checkbox"
            checked={unassigned}
            onChange={(e) => setFilter('unassigned', e.target.checked ? 'true' : '')}
          />
          Unassigned only
        </label>
        <label>
          Sort
          <select value={order ?? ''} onChange={(e) => setFilter('order', e.target.value)}>
            <option value="">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
        </label>
        <label>
          From
          <input type="date" value={from ?? ''} onChange={(e) => setFilter('from', e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to ?? ''} onChange={(e) => setFilter('to', e.target.value)} />
        </label>
        {hasActiveFilter && <button type="button" onClick={clearFilters}>Clear filters</button>}
      </div>
      <p>Dates are UTC days.</p>
      {rangeInvalid ? (
        <p role="alert">From must not be after To.</p>
      ) : (
      <AsyncView state={incidents} isEmpty={(p) => p.items.length === 0} emptyText={filters.q ? `No incidents match "${filters.q}".` : 'No incidents found.'}>
        {() => (
          <>
          {firstPage?.total != null && (
            <p>
              {firstPage.total} {firstPage.total === 1 ? 'incident' : 'incidents'}
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Title</th>
                <th>Severity</th>
                <th>Status</th>
                <th>Service</th>
                <th>Responder</th>
                <th>Owner</th>
                <th>Tags</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {(loaded ?? []).map((i) => (
                <tr key={i.id}>
                  <td>{i.id}</td>
                  <td>
                    <Link to={`/incidents/${i.id}`} state={{ from: location.search }}>{i.title}</Link>
                  </td>
                  <td>
                    <SeverityBadge severity={i.severity} />
                  </td>
                  <td>
                    <StatusBadge status={i.status} />
                  </td>
                  <td>{serviceNames.get(i.service_id) ?? `Service #${i.service_id}`}</td>
                  <td>{i.responder ?? '—'}</td>
                  <td title={i.owner_email ?? undefined}>{i.owner_name ?? '—'}</td>
                  <td>
                    <TagChips tags={i.tags} />
                  </td>
                  <td>{formatTime(i.created_at, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {moreError && <p role="alert">{moreError}</p>}
          {nextCursor !== null && (
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
          </>
        )}
      </AsyncView>
      )}
    </section>
  );
}
