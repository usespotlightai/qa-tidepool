import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { IncidentFilters, Page } from '../api/client';
import type { Incident, IncidentStatus, Severity } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { SeverityBadge, StatusBadge, TagChips } from '../components/Badges';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

const STATUSES: readonly IncidentStatus[] = ['triggered', 'acknowledged', 'resolved'];
const SEVERITIES: readonly Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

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

function parseTag(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseOrder(value: string | null): 'asc' | undefined {
  return value === 'asc' ? 'asc' : undefined;
}

interface OwnerOption {
  email: string;
  name: string;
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
  const tag = parseTag(params.get('tag'));
  const order = parseOrder(params.get('order'));

  const filters: IncidentFilters = {};
  if (status) filters.status = status;
  if (severity) filters.severity = severity;
  if (serviceId !== undefined) filters.service_id = serviceId;
  if (owner) filters.owner = owner;
  if (tag) filters.tag = [tag];
  const includeOld = params.get('include_old') === 'true';
  if (includeOld) filters.include_old = true;
  const unassigned = params.get('unassigned') === 'true';
  if (unassigned) filters.unassigned = true;
  if (order) filters.order = order;

  const services = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));
  const incidents = toAsyncState(
    useQuery({ queryKey: queryKeys.incidents.page(filters), queryFn: () => api.listIncidentsPage(filters) }),
  );

  // Pages after the first. Tied to the first page they continue, so a filter change (which
  // loads a new first page) discards them, and so does a response that arrives after it.
  const [more, setMore] = useState<{ base: Page<Incident>; items: Incident[]; next: string | null } | undefined>();
  const [moreError, setMoreError] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const firstPage = incidents.status === 'success' ? incidents.data : undefined;
  const continued = firstPage && more?.base === firstPage ? more : undefined;
  const nextCursor = continued ? continued.next : (firstPage?.next_cursor ?? null);

  async function loadMore() {
    if (!firstPage || nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api.listIncidentsPage({ ...filters, cursor: nextCursor });
      setMore((prev) => ({
        base: firstPage,
        items: [...(prev?.base === firstPage ? prev.items : firstPage.items), ...page.items],
        next: page.next_cursor,
      }));
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  }

  const serviceList = services.status === 'success' ? services.data : [];
  const serviceNames = useMemo(() => new Map(serviceList.map((s) => [s.id, s.name])), [serviceList]);

  const loaded = continued ? continued.items : firstPage?.items;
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
    setParams(next);
  }

  return (
    <section>
      <h1>Incidents</h1>
      <div className="filters">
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
      </div>
      <AsyncView state={incidents} isEmpty={(p) => p.items.length === 0} emptyText="No incidents found.">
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
    </section>
  );
}
