import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../api/ApiContext';
import type { PublicIncident } from '../../api/types';
import { formatUtc } from '../../format';
import { useTimeZone } from '../../TimeZoneContext';
import { queryKeys } from '../../api/queryKeys';
import { AsyncView, toAsyncState } from '../AsyncView';

// Stable: active incidents first, then resolved; API order is kept within each group.
export function orderIncidents(list: PublicIncident[]): PublicIncident[] {
  return [...list.filter((i) => i.status !== 'resolved'), ...list.filter((i) => i.status === 'resolved')];
}

export function PublicIncidentsSection() {
  const { tz } = useTimeZone();
  const api = useApi();
  const state = toAsyncState(useQuery({ queryKey: queryKeys.public.incidents(), queryFn: () => api.getPublicIncidents() }));

  return (
    <section aria-labelledby="public-incidents-heading">
      <h2 id="public-incidents-heading">Incidents</h2>
      <AsyncView state={state} isEmpty={(list) => list.length === 0} emptyText="No incidents in the last 90 days">
        {(list) => (
          <ul className="public-incidents">
            {orderIncidents(list).map((incident) => (
              <li key={incident.id}>
                <strong>{incident.title}</strong> <span>{incident.service_name}</span>{' '}
                <span className={`status-badge incident-${incident.status}`}>{incident.status}</span>
                <ul>
                  {[...incident.updates].reverse().map((u, idx) => (
                    <li key={idx}>
                      <span>{u.status}</span>: <span>{u.message}</span> <time dateTime={u.created_at}>{formatUtc(u.created_at, tz)}</time>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </AsyncView>
    </section>
  );
}
