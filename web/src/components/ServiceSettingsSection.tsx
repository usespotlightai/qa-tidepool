import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useApi } from '../api/ApiContext';
import { ApiError, type ServicePatch } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import type { Service } from '../api/types';

interface SettingsFormProps {
  service: Service;
  onClose: () => void;
}

// Number inputs are kept as strings; an empty one counts as unchanged.
function changed(value: string, current: number): number | undefined {
  if (value.trim() === '') return undefined;
  const n = Number(value);
  return n === current ? undefined : n;
}

function SettingsForm({ service, onClose }: SettingsFormProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [priority, setPriority] = useState(String(service.priority));
  const [slo, setSlo] = useState(String(service.slo_target));
  const [timeout, setTimeoutMinutes] = useState(String(service.escalation_timeout_minutes));

  const save = useMutation({
    mutationFn: (patch: ServicePatch) => api.updateService(service.id, patch),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.services.detail(updated.id), { kind: 'ok', service: updated });
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.lists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.slo.all });
      onClose();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const patch: ServicePatch = {};
    const p = changed(priority, service.priority);
    const s = changed(slo, service.slo_target);
    const t = changed(timeout, service.escalation_timeout_minutes);
    if (p !== undefined) patch.priority = p;
    if (s !== undefined) patch.slo_target = s;
    if (t !== undefined) patch.escalation_timeout_minutes = t;
    // The API rejects an empty patch with a 400; nothing to save, so just close.
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    save.mutate(patch);
  }

  const err = save.error;
  const issues = err instanceof ApiError ? err.issues : [];

  return (
    <form className="note-form" aria-label="Edit service settings" noValidate onSubmit={submit}>
      <label>
        Priority
        <input type="number" min={1} max={5} step={1} value={priority} onChange={(e) => setPriority(e.target.value)} />
      </label>
      <label>
        SLO target %
        <input type="number" min={90} max={99.999} step="any" value={slo} onChange={(e) => setSlo(e.target.value)} />
      </label>
      <label>
        Escalation timeout (minutes)
        <input type="number" min={1} max={1440} step={1} value={timeout} onChange={(e) => setTimeoutMinutes(e.target.value)} />
      </label>
      {err !== null && (
        <div role="alert">
          {issues.length > 0 ? (
            <ul>
              {issues.map((issue, i) => (
                <li key={i}>
                  {issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : (
            <p>{err.message}</p>
          )}
        </div>
      )}
      <button type="submit" disabled={save.isPending}>
        Save
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </form>
  );
}

export function ServiceSettingsSection({ service }: { service: Service }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)}>
        Edit settings
      </button>
    );
  }
  return <SettingsForm service={service} onClose={() => setEditing(false)} />;
}
