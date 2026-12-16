import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import { ApiError, type ServicePatch } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import type { Service } from '../api/types';

type Field = 'name' | 'owner_team';
type Errors = Partial<Record<Field | 'form', string>>;

export function ServiceEditForm({ service, onClose }: { service: Service; onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(service.name);
  const [ownerTeam, setOwnerTeam] = useState(service.owner_team);
  const [errors, setErrors] = useState<Errors>({});

  const update = useMutation({
    mutationFn: (patch: ServicePatch) => api.updateService(service.id, patch),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.services.detail(saved.id), { kind: 'ok', service: saved });
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.lists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.slo.all });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        const next: Errors = {};
        for (const issue of err.issues) {
          const field = issue.path[0];
          if ((field === 'name' || field === 'owner_team') && next[field] === undefined) next[field] = issue.message;
        }
        if (Object.keys(next).length > 0) {
          setErrors(next);
          return;
        }
        if (err.status === 409) {
          setErrors({ name: 'service name already in use' });
          return;
        }
        if (err.status === 404) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.services.detail(service.id) });
          return;
        }
      }
      setErrors({ form: err.message });
    },
  });

  function save() {
    const trimmedName = name.trim();
    const trimmedTeam = ownerTeam.trim();
    const next: Errors = {};
    if (trimmedName === '') next.name = 'Enter a name';
    if (trimmedTeam === '') next.owner_team = 'Enter an owner team';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const patch: ServicePatch = {};
    if (trimmedName !== service.name) patch.name = trimmedName;
    if (trimmedTeam !== service.owner_team) patch.owner_team = trimmedTeam;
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
          Name
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            disabled={saving}
            aria-invalid={errors.name !== undefined}
            aria-describedby={errors.name !== undefined ? 'service-name-error' : undefined}
          />
        </label>
        {errors.name !== undefined && <span id="service-name-error" role="alert">{errors.name}</span>}
      </p>
      <p>
        <label>
          Owner team
          <input
            type="text"
            value={ownerTeam}
            onChange={(e) => setOwnerTeam(e.target.value)}
            maxLength={64}
            disabled={saving}
            aria-invalid={errors.owner_team !== undefined}
            aria-describedby={errors.owner_team !== undefined ? 'service-owner-team-error' : undefined}
          />
        </label>
        {errors.owner_team !== undefined && <span id="service-owner-team-error" role="alert">{errors.owner_team}</span>}
      </p>
      {errors.form !== undefined && <p role="alert">{errors.form}</p>}
      <button type="submit" disabled={saving}>Save</button>
      <button type="button" disabled={saving} onClick={onClose}>Cancel</button>
    </form>
  );
}
