import { useApi } from '../api/ApiContext';
import { AsyncView } from '../components/AsyncView';
import { PublicIncidentsSection } from '../components/status/PublicIncidentsSection';
import { ServiceStatusList } from '../components/status/ServiceStatusList';
import { UptimeNotice } from '../components/status/UptimeSection';
import { StatusBanner } from '../components/status/StatusBanner';
import { TimeZoneSelect } from '../TimeZoneContext';
import { useAsync } from '../useAsync';

export function StatusPage() {
  const api = useApi();
  const state = useAsync(() => api.getPublicStatus(), [api]);
  const uptime = useAsync(() => api.getPublicUptime(), [api]);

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
