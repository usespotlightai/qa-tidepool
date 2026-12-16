import { useQuery } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import type { SloReport } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from './AsyncView';
import { BudgetBar } from './BudgetBar';

export function ServiceSloSection({ serviceId, serviceName }: { serviceId: number; serviceName: string }) {
  const api = useApi();

  const slo = toAsyncState(
    useQuery<SloReport>({
      queryKey: queryKeys.slo.service(serviceId),
      queryFn: () => api.getServiceSlo(serviceId),
    }),
  );

  return (
    <section aria-labelledby="service-slo-heading">
      <h2 id="service-slo-heading">Availability and error budget</h2>
      <AsyncView state={slo} isEmpty={() => false} emptyText="">
        {(data) => (
          <>
            <p>Last {data.window_days} days</p>
            <p>Availability: {data.availability_percent.toFixed(3)}%</p>
            <BudgetBar
              name={serviceName}
              used={data.error_budget.used_seconds}
              total={data.error_budget.total_seconds}
              remaining={data.error_budget.remaining_seconds}
            />
          </>
        )}
      </AsyncView>
    </section>
  );
}
