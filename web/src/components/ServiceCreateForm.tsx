import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import { ApiError, type ServiceInput } from '../api/client';
import { queryKeys } from '../api/queryKeys';

type Field = 'name' | 'owner_team';
type Errors = Partial<Record<Field | 'form', string>>;

export function ServiceCreateForm({ onCreated, onClose }: { onCreated?: () => void; onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [ownerTeam, setOwnerTeam] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const create = useMutation({
    mutationFn: (input: ServiceInput) => api.createService(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.services.lists() });
      setName('');
      setOwnerTeam('');
      setErrors({});
      onCreated?.();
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
      }
      setErrors({ form: err.message });
    },
  });

  function submit() {
    const trimmedName = name.trim();
    const trimmedTeam = ownerTeam.trim();
    const next: Errors = {};
    if (trimmedName === '') next.name = 'Enter a name';
    if (trimmedTeam === '') next.owner_team = 'Enter an owner team';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    create.mutate({ name: trimmedName, owner_team: trimmedTeam });
  }

  const submitting = create.isPending;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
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
            disabled={submitting}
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
            disabled={submitting}
            aria-invalid={errors.owner_team !== undefined}
            aria-describedby={errors.owner_team !== undefined ? 'service-owner-team-error' : undefined}
          />
        </label>
        {errors.owner_team !== undefined && <span id="service-owner-team-error" role="alert">{errors.owner_team}</span>}
      </p>
      {errors.form !== undefined && <p role="alert">{errors.form}</p>}
      <button type="submit" disabled={submitting}>Create service</button>
      <button type="button" disabled={submitting} onClick={onClose}>Cancel</button>
    </form>
  );
}
