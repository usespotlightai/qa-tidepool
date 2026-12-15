import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import type { SloReport } from '../api/types';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { BudgetBar, budgetUsedPercent } from '../components/BudgetBar';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

export function SloPage() {
  useDocumentTitle('SLO');
  const { tz } = useTimeZone();
  const api = useApi();
  const state = toAsyncState(useQuery({ queryKey: queryKeys.slo.all, queryFn: () => api.getSlo() }));
  const [params, setParams] = useSearchParams();
  const sort = params.get('sort') === 'budget' ? 'budget' : 'name';

  function setSort(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'budget') next.set('sort', 'budget');
    else next.delete('sort');
    setParams(next);
  }

  return (
    <section>
      <h1>SLO</h1>
      <div className="filters">
        <label>
          Sort by{' '}
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Name</option>
            <option value="budget">Least budget left</option>
          </select>
        </label>
      </div>
      <AsyncView state={state} isEmpty={(s) => s.length === 0} emptyText="No services found.">
        {(data) => {
          const reports = sort === 'budget' ? sortByBudget(data) : data;
          return (
            <table>
              <caption>Last {reports[0]?.window_days ?? 30} days</caption>
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Target</th>
                  <th>Availability</th>
                  <th>Error budget</th>
                  <th>Burn 1h</th>
                  <th>Burn 6h</th>
                  <th>Alert</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.service_id}>
                    <td>
                      <Link to={`/services/${r.service_id}`}>{r.service_name}</Link>
                    </td>
                    <td>{r.slo_target}%</td>
                    <td>{r.availability_percent.toFixed(3)}%</td>
                    <td>
                      <BudgetBar
                        name={r.service_name}
                        used={r.error_budget.used_seconds}
                        total={r.error_budget.total_seconds}
                        remaining={r.error_budget.remaining_seconds}
                      />
                    </td>
                    <td>{r.burn_rate['1h'].toFixed(1)}</td>
                    <td>{r.burn_rate['6h'].toFixed(1)}</td>
                    <td>
                      {r.alert && (
                        <span className="badge alert">
                          Alert: {r.alert.burn_rate_1h.toFixed(1)}× burn at {formatTime(r.alert.triggered_at, tz)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }}
      </AsyncView>
    </section>
  );
}

function sortByBudget(reports: SloReport[]): SloReport[] {
  const used = (r: SloReport) => budgetUsedPercent(r.error_budget.used_seconds, r.error_budget.total_seconds);
  return [...reports].sort(
    (a, b) =>
      used(b) - used(a) ||
      a.service_name.localeCompare(b.service_name, undefined, { sensitivity: 'base' }) ||
      a.service_id - b.service_id,
  );
}
