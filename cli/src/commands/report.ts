import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { parseOptionalWhen } from '../dates.js';
import { UsageError } from '../errors.js';
import { resolveService } from '../resolve.js';
import { formatDuration, formatPercent, formatTime, table } from '../format.js';
import type { WeeklyReport } from '../types.js';

const USAGE = 'tidepool report [[--from <date|ISO>] [--to <date|ISO>] | [--week <YYYY-Www>]] [--team <name>] [--service <name|id>] [--include-loadtest] [--json]';

/** Compact duration such as `45s`, `12m30s`, `1h5m`, `2d3h`; `-` for null. Zero smaller units are kept below the top unit only when needed (`1h`, `5m`). */
export function compactDuration(seconds: number | null): string {
  if (seconds === null) return '-';
  const s = Math.round(Math.abs(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const unit = (n: number, u: string) => (n > 0 ? `${n}${u}` : '');
  if (d > 0) return unit(d, 'd') + unit(h, 'h');
  if (h > 0) return unit(h, 'h') + unit(m, 'm');
  if (m > 0) return unit(m, 'm') + unit(sec, 's');
  return `${sec}s`;
}

function section(title: string, body: string): string {
  return `${title}\n${body}`;
}

export function renderReport(r: WeeklyReport, tz = 'UTC'): string {
  const parts: string[] = [];
  parts.push(`Weekly report ${formatTime(r.from, tz)} .. ${formatTime(r.to, tz)}\n` + (r.team !== null ? `Team: ${r.team}\n` : ''));

  const services = r.response_times.services;
  parts.push(
    section(
      'Response times',
      services.length === 0
        ? 'no incidents in range\n'
        : table(
            services.map((s) => ({
              service: s.service_name,
              incidents: String(s.incident_count),
              a50: compactDuration(s.mtta.median_seconds),
              a90: compactDuration(s.mtta.p90_seconds),
              r50: compactDuration(s.mttr.median_seconds),
              r90: compactDuration(s.mttr.p90_seconds),
            })),
            [
              { header: 'SERVICE', key: 'service' },
              { header: 'INCIDENTS', key: 'incidents' },
              { header: 'MTTA MEDIAN', key: 'a50' },
              { header: 'MTTA P90', key: 'a90' },
              { header: 'MTTR MEDIAN', key: 'r50' },
              { header: 'MTTR P90', key: 'r90' },
            ],
          ),
    ),
  );

  const weeks = r.volume.weeks;
  parts.push(
    section(
      'Weekly volume',
      weeks.length === 0
        ? 'no data\n'
        : table(
            weeks.map((w) => ({
              week: w.week_start,
              s1: String(w.by_severity.SEV1),
              s2: String(w.by_severity.SEV2),
              s3: String(w.by_severity.SEV3),
              s4: String(w.by_severity.SEV4),
              total: String(w.total),
            })),
            [
              { header: 'WEEK', key: 'week' },
              { header: 'SEV1', key: 's1' },
              { header: 'SEV2', key: 's2' },
              { header: 'SEV3', key: 's3' },
              { header: 'SEV4', key: 's4' },
              { header: 'TOTAL', key: 'total' },
            ],
          ),
    ),
  );

  parts.push(
    section(
      'SLO budget (current 30 days)',
      r.slo.length === 0
        ? 'no services\n'
        : table(
            r.slo.map((s) => ({
              service: s.service_name,
              availability: formatPercent(s.availability_percent),
              left:
                s.budget_remaining_seconds < 0
                  ? `over by ${formatDuration(s.budget_remaining_seconds)}`
                  : formatDuration(s.budget_remaining_seconds),
            })),
            [
              { header: 'SERVICE', key: 'service' },
              { header: 'AVAILABILITY', key: 'availability' },
              { header: 'BUDGET LEFT', key: 'left' },
            ],
          ),
    ),
  );

  const ai = r.action_items;
  const lines = ai.items.map(
    (i) =>
      `#${i.id} ${i.title}  due ${i.due_date ?? '-'}  owner ${i.owner_email ?? '-'}${i.overdue ? '  OVERDUE' : ''}\n`,
  );
  parts.push(
    section(
      'Open action items',
      ai.items.length === 0 && ai.open_count === 0
        ? 'none\n'
        : `${ai.open_count} open, ${ai.overdue_count} overdue\n${lines.join('')}`,
    ),
  );
  return parts.join('\n');
}

export const reportCommand: Command = {
  name: 'report',
  summary: 'Weekly incident report',
  usage: USAGE,
  async run(ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          from: { type: 'string' },
          to: { type: 'string' },
          week: { type: 'string' },
          team: { type: 'string' },
          service: { type: 'string' },
          'include-loadtest': { type: 'boolean' },
          json: { type: 'boolean' },
          url: { type: 'string' },
          tz: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${USAGE}`);
    }
    const { values, positionals } = parsed;
    if (positionals.length > 1) throw new UsageError(`unexpected argument "${positionals[1]}"\nusage: ${USAGE}`);
    if (values.week !== undefined && (values.from !== undefined || values.to !== undefined)) {
      throw new UsageError('--week cannot be combined with --from or --to');
    }
    if (values.week !== undefined && values.week.trim() === '') throw new UsageError('--week must not be empty');
    const from = parseOptionalWhen('from', values.from, 'start');
    const to = parseOptionalWhen('to', values.to, 'end');
    if (from !== undefined && to !== undefined && from > to) throw new UsageError('--from must not be after --to');
    if (values.team !== undefined && values.team.trim() === '') throw new UsageError('--team must not be empty');
    if (values.service !== undefined && values.service.trim() === '') throw new UsageError('--service must not be empty');
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const svc = values.service !== undefined ? await resolveService(client, values.service) : undefined;
    const report = await client.getWeeklyReport({
      ...(from !== undefined ? { from: new Date(from).toISOString() } : {}),
      ...(to !== undefined ? { to: new Date(to).toISOString() } : {}),
      ...(values.week !== undefined ? { week: values.week } : {}),
      ...(values.team !== undefined ? { team: values.team } : {}),
      ...(svc !== undefined ? { service_id: svc.id } : {}),
      ...(values['include-loadtest'] === true ? { include_loadtest: true } : {}),
    });
    ctx.out(values.json === true ? JSON.stringify(report, null, 2) + '\n' : renderReport(report, ctx.tz));
    return 0;
  },
};
