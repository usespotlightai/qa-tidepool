import { useApi } from '../api/ApiContext';
import { AsyncView } from '../components/AsyncView';
import { PublicIncidentsSection } from '../components/status/PublicIncidentsSection';
import { ServiceStatusList } from '../components/status/ServiceStatusList';
import { StatusBanner } from '../components/status/StatusBanner';
import { useAsync } from '../useAsync';

export function StatusPage() {
  const api = useApi();
  const state = useAsync(() => api.getPublicStatus(), [api]);

  return (
    <div className="status-page">
      <header>
        <h1>Tidepool status</h1>
      </header>
      <main>
        <AsyncView state={state} isEmpty={(s) => s.services.length === 0} emptyText="No services to report.">
          {(status) => (
            <>
              <StatusBanner services={status.services} />
              <ServiceStatusList services={status.services} />
            </>
          )}
        </AsyncView>
        <PublicIncidentsSection />
      </main>
    </div>
  );
}
