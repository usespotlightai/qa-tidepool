import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { PublicIncidentsSection } from '../components/status/PublicIncidentsSection';
import { ServiceStatusList } from '../components/status/ServiceStatusList';
import { UptimeRangeSelect } from '../components/status/UptimeRangeSelect';
import { UptimeNotice } from '../components/status/UptimeSection';
import { StatusBanner } from '../components/status/StatusBanner';
import { formatUtc } from '../format';
import { TimeZoneSelect, useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

const STATUS_POLL_MS = 60_000;
// Shared by the status and uptime queries: poll while visible, refetch when the tab comes back.
const STATUS_POLL_OPTIONS = {
  refetchInterval: STATUS_POLL_MS,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
} as const;

export function StatusPage() {
  useDocumentTitle('Status');
  const api = useApi();
  const { tz } = useTimeZone();
  const state = toAsyncState(
    useQuery({ queryKey: queryKeys.public.status(), queryFn: () => api.getPublicStatus(), ...STATUS_POLL_OPTIONS }),
  );
  const [params, setParams] = useSearchParams();
  const days = params.get('days') === '30' ? 30 : 90;
  const uptime = toAsyncState(
    useQuery({
      queryKey: queryKeys.public.uptime(days),
      queryFn: () => api.getPublicUptime(days),
      placeholderData: keepPreviousData,
      ...STATUS_POLL_OPTIONS,
    }),
  );
  const setDays = (next: number) => {
    const p = new URLSearchParams(params);
    if (next === 90) p.delete('days');
    else p.set('days', String(next));
    setParams(p, { replace: true });
  };

  return (
    <div className="status-page">
      <header>
        <h1>Tidepool status</h1>
        <TimeZoneSelect />
      </header>
      <main>
        <AsyncView state={state} isEmpty={(s) => s.services.length === 0} emptyText="No services to report.">
          {(status) => (
            <>
              {status.generated_at && !Number.isNaN(new Date(status.generated_at).getTime()) && (
                <p className="status-updated">
                  Updated <time dateTime={status.generated_at}>{formatUtc(status.generated_at, tz)}</time>
                </p>
              )}
              <StatusBanner services={status.services} />
              <UptimeRangeSelect days={days} onChange={setDays} />
              <UptimeNotice state={uptime} />
              <ServiceStatusList services={status.services} uptime={uptime} />
            </>
          )}
        </AsyncView>
        <PublicIncidentsSection />
      </main>
    </div>
  );
}
