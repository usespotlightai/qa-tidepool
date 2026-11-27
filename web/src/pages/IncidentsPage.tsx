import { useMemo } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { IncidentFilters } from '../api/client';
import type { IncidentStatus, Severity } from '../api/types';
import { AsyncView } from '../components/AsyncView';
import { SeverityBadge, StatusBadge } from '../components/Badges';
import { formatTime } from '../format';
import { useAsync } from '../useAsync';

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

export function IncidentsPage() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const status = parseStatus(params.get('status'));
  const severity = parseSeverity(params.get('severity'));
  const serviceId = parseServiceId(params.get('service_id'));

  const services = useAsync(() => api.listServices(), [api]);
  const incidents = useAsync(() => {
    const filters: IncidentFilters = {};
    if (status) filters.status = status;
    if (severity) filters.severity = severity;
    if (serviceId !== undefined) filters.service_id = serviceId;
    return api.listIncidents(filters);
  }, [api, status, severity, serviceId]);

  const serviceList = services.status === 'success' ? services.data : [];
  const serviceNames = useMemo(() => new Map(serviceList.map((s) => [s.id, s.name])), [serviceList]);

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
      </div>
      <AsyncView state={incidents} isEmpty={(i) => i.length === 0} emptyText="No incidents found.">
        {(list) => (
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Title</th>
                <th>Severity</th>
                <th>Status</th>
                <th>Service</th>
                <th>Assignee</th>
                <th>Owner</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {list.map((i) => (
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
                  <td>{i.assignee ?? '—'}</td>
                  <td title={i.owner_email ?? undefined}>{i.owner_name ?? '—'}</td>
                  <td>{formatTime(i.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AsyncView>
    </section>
  );
}
