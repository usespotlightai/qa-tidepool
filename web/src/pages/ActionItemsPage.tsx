import { useQuery } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { ActionItemFilters } from '../api/client';
import type { ActionItemStatus } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { useDocumentTitle } from '../useDocumentTitle';

const STATUSES: readonly ActionItemStatus[] = ['open', 'done'];

function parseStatus(value: string | null): ActionItemStatus | undefined {
  return STATUSES.find((s) => s === value);
}

function parseServiceId(value: string | null): number | undefined {
  if (value === null || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

function parseOwner(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function ActionItemsPage() {
  useDocumentTitle('Action items');
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const overdue = params.get('overdue') === 'true';
  const status = parseStatus(params.get('status'));
  const serviceId = parseServiceId(params.get('service_id'));
  const owner = parseOwner(params.get('owner'));
  const team = parseOwner(params.get('team'));
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);

  const filters: ActionItemFilters = {};
  if (overdue) filters.overdue = true;
  if (status) filters.status = status;
  if (serviceId !== undefined) filters.service_id = serviceId;
  if (owner) filters.owner = owner;
  if (team) filters.team = team;
  const items = toAsyncState(
    useQuery({ queryKey: queryKeys.actionItems.list(filters), queryFn: () => api.listActionItems(filters) }),
  );
  const services = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));
  const serviceList = services.status === 'success' ? services.data : [];
  const serviceMissing =
    serviceId !== undefined && services.status === 'success' && !serviceList.some((s) => s.id === serviceId);

  const teamOptions = useMemo(() => {
    const teams = new Set<string>();
    for (const s of serviceList) if (s.owner_team) teams.add(s.owner_team);
    if (team) teams.add(team);
    return [...teams].sort();
  }, [serviceList, team]);

  const unfiltered = toAsyncState(
    useQuery({ queryKey: queryKeys.actionItems.list({}), queryFn: () => api.listActionItems({}) }),
  );
  const unfilteredData = unfiltered.status === 'success' ? unfiltered.data : [];
  const ownerOptions = useMemo(() => {
    const byEmail = new Map<string, string>();
    for (const item of unfilteredData) {
      if (item.owner_email) {
        const key = item.owner_email.toLowerCase();
        if (!byEmail.has(key)) byEmail.set(key, item.owner_email);
      }
    }
    if (owner && !byEmail.has(owner.toLowerCase())) byEmail.set(owner.toLowerCase(), owner);
    return [...byEmail.values()].sort();
  }, [unfilteredData, owner]);
  const ownerMissing = owner && !ownerOptions.some((o) => o.toLowerCase() === owner.toLowerCase());

  const setStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: ActionItemStatus }) => api.updateActionItem(id, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.actionItems.all }),
  });

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next);
  }

  async function setStatus(id: number, status: ActionItemStatus) {
    setPendingId(id);
    setMarkError(null);
    try {
      await setStatusMutation.mutateAsync({ id, status });
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingId(null);
    }
  }

  return (
    <section>
      <h1>Action items</h1>
      <div className="filters">
        <label>
          <input
            type="checkbox"
            checked={overdue}
            onChange={(e) => setFilter('overdue', e.target.checked ? 'true' : '')}
          />
          Overdue only
        </label>
        <label>
          Status
          <select value={status ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Service
          <select value={serviceId ?? ''} onChange={(e) => setFilter('service_id', e.target.value)}>
            <option value="">All</option>
            {serviceList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            {serviceMissing && <option value={serviceId}>{`Service #${serviceId}`}</option>}
          </select>
        </label>
        <label>
          Team
          <select value={team ?? ''} onChange={(e) => setFilter('team', e.target.value)}>
            <option value="">All</option>
            {teamOptions.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Owner
          <select value={owner ?? ''} onChange={(e) => setFilter('owner', e.target.value)}>
            <option value="">All</option>
            {ownerOptions.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
            {ownerMissing && <option value={owner}>{owner}</option>}
          </select>
        </label>
      </div>
      {markError && <p role="alert">{markError}</p>}
      <AsyncView state={items} isEmpty={(i) => i.length === 0} emptyText="No action items found.">
        {(list) => (
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Owner</th>
                <th>Due date</th>
                <th>Status</th>
                <th>Service</th>
                <th>Postmortem</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id}>
                  <td>{i.title}</td>
                  <td>{i.owner_email}</td>
                  <td>{i.due_date}</td>
                  <td>
                    {i.status}
                    {i.overdue && (
                      <>
                        {' '}
                        <span className="overdue-label">Overdue</span>
                      </>
                    )}
                  </td>
                  <td>
                    <Link to={`/services/${i.service_id}`}>{i.service_name}</Link>
                  </td>
                  <td>
                    <Link to={`/incidents/${i.incident_id}/postmortem`}>Postmortem</Link>
                  </td>
                  <td>
                    {i.status === 'open' && (
                      <button
                        type="button"
                        aria-label={`Mark done: ${i.title}`}
                        disabled={pendingId === i.id}
                        onClick={() => void setStatus(i.id, 'done')}
                      >
                        Mark done
                      </button>
                    )}
                    {i.status === 'done' && (
                      <button
                        type="button"
                        aria-label={`Reopen: ${i.title}`}
                        disabled={pendingId === i.id}
                        onClick={() => void setStatus(i.id, 'open')}
                      >
                        Reopen
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AsyncView>
    </section>
  );
}
