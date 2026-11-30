import type { PublicService } from '../../api/types';
import { BANNER_TEXT, overallStatus } from './overallStatus';

export function StatusBanner({ services }: { services: PublicService[] }) {
  const status = overallStatus(services);
  return (
    <p className={`status-banner status-${status}`} data-testid="status-banner">
      {BANNER_TEXT[status]}
    </p>
  );
}
