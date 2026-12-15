import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import { ApiError, type IncidentPatch } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import type { Incident, Severity } from '../api/types';

const SEVERITIES: readonly Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

type Field = 'title' | 'severity';
type Errors = Partial<Record<Field | 'form', string>>;

export function IncidentEditForm({ incident, onClose }: { incident: Incident; onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(incident.title);
  const [severity, setSeverity] = useState(incident.severity);
  const [errors, setErrors] = useState<Errors>({});

  const update = useMutation({
    mutationFn: (patch: IncidentPatch) => api.updateIncident(incident.id, patch),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.incidents.detail(incident.id), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.timeline(incident.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.lists() });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        const next: Errors = {};
        for (const issue of err.issues) {
          const field = issue.path[0];
          if ((field === 'title' || field === 'severity') && next[field] === undefined) next[field] = issue.message;
        }
        if (Object.keys(next).length > 0) {
          setErrors(next);
          return;
        }
        if (err.status === 404) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.incidents.detail(incident.id) });
          return;
        }
      }
      setErrors({ form: err.message });
    },
  });

  function save() {
    const trimmedTitle = title.trim();
    const next: Errors = {};
    if (trimmedTitle === '') next.title = 'Enter a title';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const patch: IncidentPatch = {};
    if (trimmedTitle !== incident.title) patch.title = trimmedTitle;
    if (severity !== incident.severity) patch.severity = severity;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    update.mutate(patch);
  }

  const saving = update.isPending;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <p>
        <label>
          Title
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            disabled={saving}
            aria-invalid={errors.title !== undefined}
            aria-describedby={errors.title !== undefined ? 'incident-title-error' : undefined}
          />
        </label>
        {errors.title !== undefined && <span id="incident-title-error" role="alert">{errors.title}</span>}
      </p>
      <p>
        <label>
          Severity
          <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} disabled={saving}>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        {errors.severity !== undefined && <span id="incident-severity-error" role="alert">{errors.severity}</span>}
      </p>
      {errors.form !== undefined && <p role="alert">{errors.form}</p>}
      <button type="submit" disabled={saving}>Save</button>
      <button type="button" disabled={saving} onClick={onClose}>Cancel</button>
    </form>
  );
}
