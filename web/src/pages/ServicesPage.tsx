import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';

export function ServicesPage() {
  const api = useApi();
  const state = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));

  return (
    <section>
      <h1>Services</h1>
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
