import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { useDocumentTitle } from '../useDocumentTitle';

export function ServicesPage() {
  useDocumentTitle('Services');
  const api = useApi();
  const [archived, setArchived] = useState(false);
  const state = toAsyncState(
    useQuery({ queryKey: queryKeys.services.list({ archived }), queryFn: () => api.listServices({ archived }) }),
  );

  return (
    <section>
      <h1>Services</h1>
      <label>
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
      </label>
      <AsyncView state={state} isEmpty={(s) => s.length === 0} emptyText="No services found.">
        {(services) => (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Owner team</th>
                <th>Priority</th>
              </tr>
            </thead>
            <tbody>
              {services.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link to={`/services/${s.id}`}>{s.name}</Link>
                    {s.archived_at ? <> <span>Archived</span></> : null}
                  </td>
                  <td>{s.owner_team}</td>
                  <td>{s.priority}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AsyncView>
    </section>
  );
}
