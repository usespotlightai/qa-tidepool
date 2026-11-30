import type { Severity, VolumeWeek } from '../api/types';

const SEVERITIES: Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const WIDTH = 640;
const HEIGHT = 280;
const MARGIN = { top: 10, right: 10, bottom: 30, left: 36 };
const PLOT_W = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_H = HEIGHT - MARGIN.top - MARGIN.bottom;

export function VolumeChart({ weeks }: { weeks: VolumeWeek[] }) {
  const yMax = Math.max(1, ...weeks.map((w) => w.total));
  const slot = weeks.length > 0 ? PLOT_W / weeks.length : PLOT_W;
  const barW = slot * 0.7;
  const ticks = Array.from(new Set([0, Math.ceil(yMax / 2), yMax]));
  const yFor = (n: number) => MARGIN.top + PLOT_H - (n / yMax) * PLOT_H;

  return (
    <figure>
      <svg className="volume-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-labelledby="volume-title volume-desc">
        <title id="volume-title">Incidents per week by severity</title>
        <desc id="volume-desc">
          {weeks.map((w) => `${w.week_start}: ${SEVERITIES.map((s) => `${s} ${w.by_severity[s]}`).join(', ')}`).join('; ')}
        </desc>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yFor(t)} y2={yFor(t)} stroke="#ddd" />
            <text x={MARGIN.left - 4} y={yFor(t) + 4} textAnchor="end">{t}</text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const x = MARGIN.left + i * slot + (slot - barW) / 2;
          let stacked = 0;
          return (
            <g key={w.week_start} data-testid={`week-${w.week_start}`}>
              {SEVERITIES.map((s) => {
                const n = w.by_severity[s];
                if (n <= 0) return null;
                const h = (n / yMax) * PLOT_H;
                const y = MARGIN.top + PLOT_H - ((stacked + n) / yMax) * PLOT_H;
                stacked += n;
                return (
                  <rect key={s} className={`sev-${s}`} x={x} y={y} width={barW} height={h}>
                    <title>{`${w.week_start} ${s}: ${n}`}</title>
                  </rect>
                );
              })}
              <text x={x + barW / 2} y={HEIGHT - 10} textAnchor="middle">{w.week_start}</text>
            </g>
          );
        })}
      </svg>
      <ul className="volume-legend" aria-label="Severity legend">
        {SEVERITIES.map((s) => (
          <li key={s}>
            <span className={`swatch sev-${s}`} aria-hidden="true" />
            {s}
          </li>
        ))}
      </ul>
      <table className="visually-hidden">
        <caption>Incidents per week by severity</caption>
        <thead>
          <tr>
            <th>Week</th>
            {SEVERITIES.map((s) => (
              <th key={s}>{s}</th>
            ))}
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.week_start}>
              <td>{w.week_start}</td>
              {SEVERITIES.map((s) => (
                <td key={s}>{w.by_severity[s]}</td>
              ))}
              <td>{w.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
