import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { ServiceStats } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { AsyncView, toAsyncState } from './AsyncView';

const SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;

export function ServiceStatsSection({ serviceId }: { serviceId: number }) {
  const api = useApi();
  const { tz } = useTimeZone();

  const stats = toAsyncState(
    useQuery<ServiceStats>({
      queryKey: queryKeys.services.stats(serviceId),
      queryFn: () => api.getServiceStats(serviceId),
    }),
  );

  return (
    <section aria-labelledby="service-stats-heading">
      <h2 id="service-stats-heading">Incidents</h2>
      <AsyncView state={stats} isEmpty={() => false} emptyText="">
        {(data) => (
          <>
            <p>Open incidents: {data.open.total}</p>
            <p>{SEVERITIES.map((sev) => `${sev} ${data.open.by_severity[sev]}`).join(' · ')}</p>
            {data.last_resolved ? (
              <p>
                Last resolved: <Link to={`/incidents/${data.last_resolved.id}`}>{formatTime(data.last_resolved.resolved_at, tz)}</Link>
              </p>
            ) : (
              <p>No incidents resolved yet</p>
            )}
          </>
        )}
      </AsyncView>
    </section>
  );
}
