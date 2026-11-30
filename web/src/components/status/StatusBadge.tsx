import type { ServiceStatus } from '../../api/types';

export function StatusBadge({ status }: { status: ServiceStatus }) {
  return <span className={`status-badge status-${status}`}>{status}</span>;
}
