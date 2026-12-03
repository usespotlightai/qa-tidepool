import { useQuery } from '@tanstack/react-query';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { ServiceOnCall, ServiceRotation } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from './AsyncView';

type Loaded =
  | { kind: 'none' }
  | { kind: 'not-started'; rotation: ServiceRotation }
  | { kind: 'active'; rotation: ServiceRotation; onCall: ServiceOnCall };

function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function OnCallSection({ serviceId }: { serviceId: number }) {
  const api = useApi();

  const loaded = toAsyncState(
    useQuery<Loaded>({
      queryKey: queryKeys.oncall.service(serviceId),
      queryFn: async () => {
        let rotation: ServiceRotation;
        try {
          rotation = await api.getServiceRotation(serviceId);
        } catch (err) {
          if (isNotFound(err)) return { kind: 'none' };
          throw err;
        }
        try {
          return { kind: 'active', rotation, onCall: await api.getServiceOnCall(serviceId) };
        } catch (err) {
          if (isNotFound(err)) return { kind: 'not-started', rotation };
          throw err;
        }
      },
    }),
  );

  return (
    <section aria-labelledby="on-call-heading">
      <h2 id="on-call-heading">On-call</h2>
      <AsyncView state={loaded} isEmpty={() => false} emptyText="">
        {(data) => {
          if (data.kind === 'none') return <p>No on-call rotation set</p>;
          const { rotation } = data;
          const currentEmail = data.kind === 'active' ? data.onCall.person.email : undefined;
          return (
            <>
              {data.kind === 'active' ? (
                <div className="on-call-now">
                  <h3>On call now</h3>
                  <p>
                    <strong>{data.onCall.person.name}</strong> ({data.onCall.person.email})
                  </p>
                  <p>
                    Shift: {data.onCall.shift_start} to {data.onCall.shift_end}, handover at 00:00 UTC
                  </p>
                </div>
              ) : (
                <p>Rotation starts on {rotation.start_date}</p>
              )}
              <h3>Rotation</h3>
              <ol>
                {rotation.people.map((person, i) => {
                  const current = person.email === currentEmail;
                  return (
                    <li key={i} className={current ? 'on-call-current' : undefined} aria-current={current ? 'true' : undefined}>
                      {person.name}, {person.email}
                      {current ? ' (on call)' : ''}
                    </li>
                  );
                })}
              </ol>
              <p>Handover every {capitalise(rotation.handover_weekday)}, 00:00 UTC</p>
            </>
          );
        }}
      </AsyncView>
    </section>
  );
}
