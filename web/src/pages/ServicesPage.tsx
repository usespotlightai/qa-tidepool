import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { Service } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { useDebouncedValue } from '../useDebouncedValue';
import { useDocumentTitle } from '../useDocumentTitle';

/** Distinct owner teams, sorted case-insensitively; a selected team missing from the list is kept. */
function teamOptions(services: Service[], selected: string): string[] {
  const teams = new Set(services.map((s) => s.owner_team));
  if (selected !== '') teams.add(selected);
  return [...teams].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b));
}

export function ServicesPage() {
  useDocumentTitle('Services');
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const team = params.get('team') ?? '';
  const [archived, setArchived] = useState(false);
  const q = (params.get('q') ?? '').trim();
  const [text, setText] = useState(params.get('q') ?? '');
  const debouncedText = useDebouncedValue(text, 250).trim();

  useEffect(() => {
    if (debouncedText === q) return;
    const next = new URLSearchParams(params);
    if (debouncedText) next.set('q', debouncedText);
    else next.delete('q');
    setParams(next, { replace: true });
    // Only a settled term writes the URL, so `params` and `q` are deliberately not dependencies.
  }, [debouncedText]);

  const options = q ? { archived, q } : { archived };
  const query = useQuery({
    queryKey: queryKeys.services.list(options),
    queryFn: () => api.listServices(options),
    placeholderData: keepPreviousData,
  });
  const state = toAsyncState(query);
  const teams = teamOptions(query.data ?? [], team);

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next);
  }

  return (
    <section>
      <h1>Services</h1>
      <div className="filters">
        <label>
          Search services{' '}
          <input type="search" aria-label="Search services" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <label>
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
        </label>
        <label>
          Owner team
          <select value={team} onChange={(e) => setFilter('team', e.target.value)}>
            <option value="">All teams</option>
            {teams.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      </div>
      <AsyncView state={state} isEmpty={(s) => s.length === 0 && team === ''}
        emptyText={q ? `No services match "${q}".` : 'No services found.'}
      >
        {(services) => {
          const visible = team === '' ? services : services.filter((s) => s.owner_team === team);
          if (visible.length === 0) {
            return (
              <>
                <p>No services found.</p>
                <button type="button" onClick={() => setFilter('team', '')}>
                  Clear filter
                </button>
              </>
            );
          }
          return (
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Owner team</th>
                  <th>Priority</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/services/${s.id}`}>{s.name}</Link>
                      {s.archived_at ? <> <span>Archived</span></> : null}
                    </td>
                    <td>
                      <Link to={`/teams/${encodeURIComponent(s.owner_team)}/channels`}>{s.owner_team}</Link>
                    </td>
                    <td>{s.priority}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }}
      </AsyncView>
    </section>
  );
}
