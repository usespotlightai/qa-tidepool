import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import type { Service } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { ServiceCreateForm } from '../components/ServiceCreateForm';
import { useDebouncedValue } from '../useDebouncedValue';
import { useDocumentTitle } from '../useDocumentTitle';

/** Distinct owner teams, sorted case-insensitively; a selected team missing from the list is kept. */
function teamOptions(services: Service[], selected: string): string[] {
  const teams = new Set(services.map((s) => s.owner_team));
  if (selected !== '') teams.add(selected);
  return [...teams].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b));
}

type SortKey = 'name' | 'priority';
type SortDir = 'asc' | 'desc';

/** A copy of the list ordered by `sort` (ties by id ascending); no `sort` keeps the API's id order. */
function sortServices(services: Service[], sort: SortKey | null, dir: SortDir): Service[] {
  if (sort === null) return services;
  const sign = dir === 'desc' ? -1 : 1;
  return [...services].sort((a, b) => {
    const primary =
      sort === 'name' ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.priority - b.priority;
    return primary * sign || a.id - b.id;
  });
}

export function ServicesPage() {
  useDocumentTitle('Services');
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const team = params.get('team') ?? '';
  const sort: SortKey | null = params.get('sort') === 'name' || params.get('sort') === 'priority' ? (params.get('sort') as SortKey) : null;
  const dir: SortDir = params.get('dir') === 'desc' ? 'desc' : 'asc';
  const [archived, setArchived] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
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

  function toggleSort(key: SortKey) {
    const next = new URLSearchParams(params);
    if (sort !== key) {
      next.set('sort', key);
      next.set('dir', 'asc');
    } else if (dir === 'asc') {
      next.set('dir', 'desc');
    } else {
      next.delete('sort');
      next.delete('dir');
    }
    setParams(next);
  }

  function sortHeader(key: SortKey, label: string) {
    const active = sort === key;
    return (
      <th aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => toggleSort(key)}>
          {label}
          {active ? <span aria-hidden="true"> {dir === 'asc' ? '▲' : '▼'}</span> : null}
        </button>
      </th>
    );
  }

  return (
    <section>
      <h1>Services</h1>
      <button type="button" onClick={() => setShowCreateForm(!showCreateForm)}>
        {showCreateForm ? 'Cancel' : 'New service'}
      </button>
      {showCreateForm && (
        <ServiceCreateForm
          onClose={() => setShowCreateForm(false)}
          onCreated={() => setShowCreateForm(false)}
        />
      )}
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
          const visible = sortServices(team === '' ? services : services.filter((s) => s.owner_team === team), sort, dir);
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
                  {sortHeader('name', 'Name')}
                  <th>Owner team</th>
                  {sortHeader('priority', 'Priority')}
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
