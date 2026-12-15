import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { Incident } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from './AsyncView';
import { SeverityBadge, StatusBadge } from './Badges';

const RECENT_LIMIT = 5;

export function ServiceRecentIncidentsSection({ serviceId }: { serviceId: number }) {
  const api = useApi();

  const incidents = toAsyncState(
    useQuery<Incident[]>({
      queryKey: queryKeys.services.incidents(serviceId, RECENT_LIMIT),
      queryFn: () => api.listServiceIncidents(serviceId, { limit: RECENT_LIMIT }),
    }),
  );

  return (
    <section aria-labelledby="service-recent-incidents-heading">
      <h2 id="service-recent-incidents-heading">Recent incidents</h2>
      <AsyncView state={incidents} isEmpty={(data) => data.length === 0} emptyText="No incidents yet">
        {(data) => (
          <ul>
            {data.map((incident) => (
              <li key={incident.id}>
                <Link to={`/incidents/${incident.id}`}>{incident.title}</Link> <SeverityBadge severity={incident.severity} />{' '}
                <StatusBadge status={incident.status} />
              </li>
            ))}
          </ul>
        )}
      </AsyncView>
    </section>
  );
}
