import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import type { SloReport } from '../api/types';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { BudgetBar, budgetUsedPercent } from '../components/BudgetBar';
import { formatTime, teamOptions } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

export function SloPage() {
  useDocumentTitle('SLO');
  const { tz } = useTimeZone();
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const urlTeam = params.get('team') ?? '';
  const sort = params.get('sort') === 'budget' ? 'budget' : 'name';
  const openOnly = params.get('open_alerts') === 'true';

  const servicesQuery = useQuery({
    queryKey: queryKeys.services.list({ archived: false }),
    queryFn: () => api.listServices({ archived: false }),
  });
  const allTeamsFromServices = teamOptions(servicesQuery.data ?? [], '');
  const effectiveTeam = allTeamsFromServices.includes(urlTeam) ? urlTeam : '';
  const teams = allTeamsFromServices;

  const sloQuery = useQuery({
    queryKey: queryKeys.slo.list(effectiveTeam),
    queryFn: () => api.getSlo(effectiveTeam ? { team: effectiveTeam } : undefined),
    enabled: servicesQuery.status !== 'pending',
    placeholderData: keepPreviousData,
  });
  const state = toAsyncState(sloQuery);

  function setTeam(value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete('team');
    else next.set('team', value);
    setParams(next);
  }

  function setSort(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'budget') next.set('sort', 'budget');
    else next.delete('sort');
    setParams(next);
  }

  function setOpenOnly(checked: boolean) {
    const next = new URLSearchParams(params);
    if (checked) next.set('open_alerts', 'true');
    else next.delete('open_alerts');
    setParams(next);
  }

  return (
    <section>
      <h1>SLO</h1>
      <div className="filters">
        <label>
          Team{' '}
          <select value={effectiveTeam} onChange={(e) => setTeam(e.target.value)}>
            <option value="">All teams</option>
            {teams.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sort by{' '}
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Name</option>
            <option value="budget">Least budget left</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Open alerts only
        </label>
      </div>
      <AsyncView state={state} isEmpty={(s) => s.length === 0} emptyText="No services found.">
        {(data) => {
          const sorted = sort === 'budget' ? sortByBudget(data) : data;
          const reports = openOnly ? sorted.filter((r) => r.alert) : sorted;
          if (reports.length === 0) return <p>No services with an open alert.</p>;
          return (
            <table>
              <caption>Last {data[0]?.window_days ?? 30} days</caption>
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
