import type { PublicService, PublicUptime } from '../../api/types';
import { formatUtc } from '../../format';
import type { AsyncState } from '../../useAsync';
import { StatusBadge } from './StatusBadge';
import { UptimeSection } from './UptimeSection';

export function ServiceStatusList({ services, uptime }: { services: PublicService[]; uptime?: AsyncState<PublicUptime> }) {
  return (
    <ul className="service-status-list">
      {services.map((s) => (
        <li key={s.id}>
          <span>{s.name}</span> <StatusBadge status={s.status} />
          {s.active_maintenance && (
            <div>
              Maintenance: {s.active_maintenance.title} until {formatUtc(s.active_maintenance.ends_at)}
            </div>
          )}
          {s.next_maintenance && (
            <div>
              Next maintenance: {s.next_maintenance.title} {formatUtc(s.next_maintenance.starts_at)} –{' '}
              {formatUtc(s.next_maintenance.ends_at)}
            </div>
          )}
          {uptime?.status === 'success' && <UptimeSection uptime={uptime.data.services.find((u) => u.id === s.id)} />}
        </li>
      ))}
    </ul>
  );
}
