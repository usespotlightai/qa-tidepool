import type { PublicServiceUptime, PublicUptime } from '../../api/types';
import type { AsyncState } from '../AsyncView';
import { averageUptime, formatPercent, uptimeLevel } from './uptime';

/** Loading / error message for the uptime fetch; renders nothing once it succeeded. */
export function UptimeNotice({ state }: { state: AsyncState<PublicUptime> }) {
  if (state.status === 'loading') return <p role="status">Loading uptime…</p>;
  if (state.status === 'error')
    return (
      <div>
        <p role="alert">Uptime unavailable: {state.error}</p>
        {state.retry && (
          <button type="button" onClick={state.retry}>
            Retry
          </button>
        )}
      </div>
    );
  return null;
}

export function UptimeSection({ uptime }: { uptime: PublicServiceUptime | undefined }) {
  if (!uptime) return null;
  const avg = averageUptime(uptime.days);
  return (
    <div className="uptime-section">
      <div className="uptime-bars" role="group" aria-label={`${uptime.name} daily uptime, last ${uptime.days.length} days`}>
        {uptime.days.map((d) => {
          const label = `${d.date}: ${formatPercent(d.uptime_percent)}% uptime`;
          return <span key={d.date} className={`uptime-bar uptime-${uptimeLevel(d.uptime_percent)}`} title={label} role="img" aria-label={label} data-testid="uptime-bar" />;
        })}
      </div>
      <div className="uptime-text">
        {avg === null ? 'No data' : `${uptime.days.length}-day uptime: ${formatPercent(avg)}%`}
        <small> · Solid = 100%, striped = 99–100%, dotted = below 99%</small>
      </div>
    </div>
  );
}
