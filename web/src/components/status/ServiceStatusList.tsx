import type { PublicService } from '../../api/types';
import { formatUtc } from '../../format';
import { StatusBadge } from './StatusBadge';

export function ServiceStatusList({ services }: { services: PublicService[] }) {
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
        </li>
      ))}
    </ul>
  );
}
