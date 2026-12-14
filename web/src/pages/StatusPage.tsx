import { useQuery } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { PublicIncidentsSection } from '../components/status/PublicIncidentsSection';
import { ServiceStatusList } from '../components/status/ServiceStatusList';
import { UptimeNotice } from '../components/status/UptimeSection';
import { StatusBanner } from '../components/status/StatusBanner';
import { formatUtc } from '../format';
import { TimeZoneSelect, useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

export function StatusPage() {
  useDocumentTitle('Status');
  const api = useApi();
  const { tz } = useTimeZone();
  const state = toAsyncState(useQuery({ queryKey: queryKeys.public.status(), queryFn: () => api.getPublicStatus() }));
  const uptime = toAsyncState(useQuery({ queryKey: queryKeys.public.uptime(), queryFn: () => api.getPublicUptime() }));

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
