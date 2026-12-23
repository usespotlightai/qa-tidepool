import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { Service } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { ServiceEditForm } from '../components/ServiceEditForm';
import { MaintenanceSection } from '../components/MaintenanceSection';
import { ServiceSettingsSection } from '../components/ServiceSettingsSection';
import { ServiceRecentIncidentsSection } from '../components/ServiceRecentIncidentsSection';
import { ServiceAlertsSection } from '../components/ServiceAlertsSection';
import { ServiceSloSection } from '../components/ServiceSloSection';
import { ServiceStatsSection } from '../components/ServiceStatsSection';
import { OnCallSection } from '../components/OnCallSection';
import { useDocumentTitle } from '../useDocumentTitle';

type Loaded = { kind: 'not-found' } | { kind: 'ok'; service: Service };

function parseId(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

export function ServiceDetailPage() {
  const api = useApi();
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);

  const toggleArchive = useMutation({
    mutationFn: ({ serviceId, archive }: { serviceId: number; archive: boolean }) =>
      archive ? api.archiveService(serviceId) : api.unarchiveService(serviceId),
    onSuccess: (service) => {
      const next: Loaded = { kind: 'ok', service };
      queryClient.setQueryData(queryKeys.services.detail(service.id), next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.lists() });
    },
  });

  const remove = useMutation({
    mutationFn: (serviceId: number) => api.deleteService(serviceId),
    onSuccess: (_, serviceId) => {
      // Drop the detail entry first so the page does not refetch a 404 on its way out.
      queryClient.removeQueries({ queryKey: queryKeys.services.detail(serviceId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.lists() });
      navigate('/services');
    },
  });

  function confirmDelete(service: Service) {
    const message =
      `Delete service "${service.name}"? This cannot be undone. ` +
      'Its on-call rotation, maintenance windows, budget alerts, probe results and webhook subscriptions are deleted too.';
    if (!window.confirm(message)) return;
    remove.mutate(service.id);
  }

  const loaded = toAsyncState(
    useQuery<Loaded>({
      queryKey: queryKeys.services.detail(id ?? 0),
      // Once deleted, stop observing: a mounted observer would otherwise re-create the removed entry and refetch a 404.
      enabled: !remove.isSuccess,
      queryFn: async () => {
        if (id === undefined) return { kind: 'not-found' };
        try {
          return { kind: 'ok', service: await api.getService(id) };
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) return { kind: 'not-found' };
          throw err;
        }
      },
    }),
  );

  useDocumentTitle(loaded.status === 'success' && loaded.data.kind === 'ok' ? loaded.data.service.name : 'Service');

  return (
    <AsyncView state={loaded} isEmpty={() => false} emptyText="">
      {(data) =>
        data.kind === 'not-found' ? (
          <section>
            <h1>Service not found</h1>
            <Link to="/services">Back to services</Link>
          </section>
        ) : (
          <section>
            <p>
              <Link to="/services">Back to services</Link>
            </p>
            <h1>{data.service.name}</h1>
            {data.service.archived_at ? <p>Archived</p> : null}
            <button
              type="button"
              disabled={toggleArchive.isPending}
              onClick={() => toggleArchive.mutate({ serviceId: data.service.id, archive: !data.service.archived_at })}
            >
              {data.service.archived_at ? 'Unarchive service' : 'Archive service'}
            </button>
            <button type="button" disabled={remove.isPending} onClick={() => confirmDelete(data.service)}>
              Delete service
            </button>
            {editing ? (
              <ServiceEditForm service={data.service} onClose={() => setEditing(false)} />
            ) : (
              <button type="button" onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            {toggleArchive.isError ? <p role="alert">{toggleArchive.error.message}</p> : null}
            {remove.isError ? <p role="alert">{remove.error.message}</p> : null}
            <dl>
              <dt>Owner team</dt>
              <dd>
                {data.service.owner_team}{' '}
                <Link to={`/teams/${encodeURIComponent(data.service.owner_team)}/channels`}>Channels for {data.service.owner_team}</Link>
              </dd>
              <dt>Priority</dt>
              <dd>{data.service.priority}</dd>
              <dt>SLO target</dt>
              <dd>{data.service.slo_target}%</dd>
              <dt>Escalation timeout</dt>
              <dd>{data.service.escalation_timeout_minutes} min</dd>
            </dl>
            <ServiceSloSection serviceId={data.service.id} serviceName={data.service.name} />
            <ServiceAlertsSection serviceId={data.service.id} />
            <ServiceSettingsSection service={data.service} />
            <ServiceStatsSection serviceId={data.service.id} />
            <ServiceRecentIncidentsSection serviceId={data.service.id} />
            <OnCallSection serviceId={data.service.id} />
            <MaintenanceSection serviceId={data.service.id} />
          </section>
        )
      }
    </AsyncView>
  );
}
