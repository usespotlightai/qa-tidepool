import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { MaintenanceWindow } from '../api/types';
import { formatUtc } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from './AsyncView';
import { MaintenanceStateBadge } from './Badges';

function isOpen(w: MaintenanceWindow): boolean {
  return w.state === 'scheduled' || w.state === 'active';
}

function byStart(a: MaintenanceWindow, b: MaintenanceWindow): number {
  return a.starts_at < b.starts_at ? -1 : a.starts_at > b.starts_at ? 1 : 0;
}

// datetime-local gives "YYYY-MM-DDTHH:mm"; read it as UTC rather than browser-local time.
function toUtcIso(value: string): string {
  return `${value}:00.000Z`;
}

export function MaintenanceSection({ serviceId }: { serviceId: number }) {
  const { tz } = useTimeZone();
  const api = useApi();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const loaded = toAsyncState(
    useQuery({ queryKey: queryKeys.maintenance.byService(serviceId), queryFn: () => api.listMaintenance(serviceId) }),
  );

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.byService(serviceId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.public.status() }),
    ]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      await api.createMaintenance(serviceId, {
        title: title.trim(),
        description,
        starts_at: toUtcIso(start),
        ends_at: toUtcIso(end),
      });
      setTitle('');
      setDescription('');
      setStart('');
      setEnd('');
      void refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel(w: MaintenanceWindow) {
    if (!window.confirm(`Cancel maintenance window "${w.title}"?`)) return;
    setCancelError(null);
    try {
      await api.cancelMaintenance(w.id);
      void refresh();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : String(err));
      if (err instanceof ApiError && err.status === 409) void refresh();
    }
  }

  function renderGroup(heading: string, windows: MaintenanceWindow[]) {
    if (windows.length === 0) return null;
    return (
      <>
        <h3>{heading}</h3>
        <ul>
          {windows.map((w) => (
            <li key={w.id}>
              <strong>{w.title}</strong> <MaintenanceStateBadge state={w.state} />
              {w.description !== '' && <p>{w.description}</p>}
              <p>
                {formatUtc(w.starts_at, tz)} – {formatUtc(w.ends_at, tz)}
              </p>
              {isOpen(w) && (
                <button type="button" aria-label={`Cancel ${w.title}`} onClick={() => void cancel(w)}>
                  Cancel
                </button>
              )}
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <section aria-labelledby="maintenance-heading">
      <h2 id="maintenance-heading">Maintenance</h2>
      <AsyncView state={loaded} isEmpty={(list) => list.length === 0} emptyText="No maintenance windows">
        {(list) => (
          <>
            {renderGroup('Upcoming and active', list.filter(isOpen).sort(byStart))}
            {renderGroup('History', list.filter((w) => !isOpen(w)).sort((a, b) => byStart(b, a)))}
          </>
        )}
      </AsyncView>
      {cancelError !== null && <p role="alert">{cancelError}</p>}
      <form className="note-form" onSubmit={(e) => void submit(e)}>
        <h3>Schedule maintenance</h3>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </label>
        <label>
          Start (UTC)
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          End (UTC)
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
        </label>
        {formError !== null && <p role="alert">{formError}</p>}
        <button type="submit" disabled={submitting}>
          Schedule
        </button>
      </form>
    </section>
  );
}
