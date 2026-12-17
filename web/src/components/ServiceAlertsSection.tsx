import { useQuery } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import type { ServiceBudgetAlert } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { AsyncView, toAsyncState } from './AsyncView';

const ALERTS_LIMIT = 10;

export function ServiceAlertsSection({ serviceId }: { serviceId: number }) {
  const api = useApi();
  const { tz } = useTimeZone();

  const alerts = toAsyncState(
    useQuery<ServiceBudgetAlert[]>({
      queryKey: queryKeys.services.alerts(serviceId, ALERTS_LIMIT),
      queryFn: () => api.listServiceAlerts(serviceId, { limit: ALERTS_LIMIT }),
    }),
  );

  return (
    <section aria-labelledby="service-alerts-heading">
      <h2 id="service-alerts-heading">Error budget alerts</h2>
      <AsyncView state={alerts} isEmpty={(data) => data.length === 0} emptyText="No budget alerts">
        {(data) => (
          <table>
            <thead>
              <tr>
                <th scope="col">Triggered</th>
                <th scope="col">Burn rate</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.map((alert) => (
                <tr key={alert.id}>
                  <td>{formatTime(alert.triggered_at, tz)}</td>
                  <td>{alert.burn_rate_1h.toFixed(1)}×</td>
                  <td>{alert.resolved_at === null ? 'Open' : 'Resolved'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AsyncView>
    </section>
  );
}
