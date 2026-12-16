import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatDuration, formatPercent, formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { BudgetAlert, SloReport } from '../types.js';

const USAGE = 'tidepool slo [service] [--team <name>] [--json] [--alerts]';

const burn = (v: number | null): string => (v === null || !Number.isFinite(v) ? 'n/a' : `${v.toFixed(2)}x`);
const left = (remaining: number): string =>
  remaining < 0 ? `over by ${formatDuration(remaining)}` : formatDuration(remaining);

function alertsTable(alerts: BudgetAlert[], tz: string): string {
  if (alerts.length === 0) return 'no budget alerts\n';
  const rows = alerts.map((a) => ({
    id: String(a.id),
    triggered: formatTime(a.triggered_at, tz),
    resolved: a.resolved_at === null ? 'open' : formatTime(a.resolved_at, tz),
    b1: burn(a.burn_rate_1h),
    threshold: burn(a.threshold),
  }));
  return table(rows, [
    { header: 'ID', key: 'id' },
    { header: 'TRIGGERED', key: 'triggered' },
    { header: 'RESOLVED', key: 'resolved' },
    { header: 'BURN 1H', key: 'b1' },
    { header: 'THRESHOLD', key: 'threshold' },
  ]);
}

function detail(r: SloReport, tz: string): string {
  const b = r.error_budget;
  const budget =
    b.remaining_seconds < 0
      ? `over budget by ${formatDuration(b.remaining_seconds)} (used ${formatDuration(b.used_seconds)} of ${formatDuration(b.total_seconds)})`
      : `used ${formatDuration(b.used_seconds)} of ${formatDuration(b.total_seconds)}, remaining ${formatDuration(b.remaining_seconds)}`;
  const alert = r.alert
    ? `OPEN since ${formatTime(r.alert.triggered_at, tz)} (burn 1h ${burn(r.alert.burn_rate_1h)} >= ${burn(r.alert.threshold)})`
    : 'none';
  return (
    `Service       ${r.service_name} (#${r.service_id})\n` +
    `Target        ${formatPercent(r.slo_target)}\n` +
    `Window        ${r.window_days} days\n` +
    `Availability  ${formatPercent(r.availability_percent)}\n` +
    `Budget        ${budget}\n` +
    `Burn 1h       ${burn(r.burn_rate['1h'])}\n` +
    `Burn 6h       ${burn(r.burn_rate['6h'])}\n` +
    `Alert         ${alert}\n`
  );
}

export const sloCommand: Command = {
  name: 'slo',
  summary: 'Show SLO status and error budget',
  usage: USAGE,
  async run(ctx) {
    // main parses leniently and drops unknown options, so check them in our own strict parse of argv.
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          json: { type: 'boolean' },
          alerts: { type: 'boolean' },
          team: { type: 'string' },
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
    // positionals[0] is the command name itself
    const rest = parsed.positionals.slice(1);
    if (rest.length > 1) throw new UsageError(`usage: ${USAGE}`);
    const json = parsed.values.json === true;
    const alerts = parsed.values.alerts === true;
    const team = parsed.values.team;
    // Budget alerts are listed per service only; the API has no cross-service alert list.
    if (alerts && rest[0] === undefined) throw new UsageError(`--alerts needs a service\nusage: ${USAGE}`);
    if (team !== undefined && rest[0] !== undefined) throw new UsageError(`--team cannot be used with a service\nusage: ${USAGE}`);
    const trimmedTeam = team?.trim();
    if (trimmedTeam === '') throw new UsageError(`--team must not be empty\nusage: ${USAGE}`);
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });

    if (rest[0] === undefined) {
      const reports = await client.getSlo(trimmedTeam === undefined ? undefined : { team: trimmedTeam });
      if (json) {
        ctx.out(JSON.stringify(reports, null, 2) + '\n');
      } else if (reports.length === 0) {
        ctx.out('no services\n');
      } else {
        const rows = reports.map((r) => ({
          service: r.service_name,
          target: formatPercent(r.slo_target),
          availability: formatPercent(r.availability_percent),
          left: left(r.error_budget.remaining_seconds),
          b1: burn(r.burn_rate['1h']),
          b6: burn(r.burn_rate['6h']),
          alert: r.alert ? 'ALERT' : '',
        }));
        ctx.out(
          table(rows, [
            { header: 'SERVICE', key: 'service' },
            { header: 'TARGET', key: 'target' },
            { header: 'AVAILABILITY', key: 'availability' },
            { header: 'BUDGET LEFT', key: 'left' },
            { header: 'BURN 1H', key: 'b1' },
            { header: 'BURN 6H', key: 'b6' },
            { header: 'ALERT', key: 'alert' },
          ]),
        );
      }
      return 0;
    }

    let svc;
    try {
      svc = await resolveService(client, rest[0]);
    } catch (e) {
      // The request asks for exit 1 here, unlike oncall's usage error.
      if (e instanceof UsageError) {
        ctx.err(`error: ${e.message}\n`);
        return 1;
      }
      throw e;
    }
    let body;
    try {
      // The API lists alerts newest first by default, so they are printed in the order received.
      body = alerts ? await client.getServiceAlerts(svc.id) : await client.getServiceSlo(svc.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: ${svc.name}: ${e.message}\n`);
        return 1;
      }
      throw e;
    }
    if (json) ctx.out(JSON.stringify(body, null, 2) + '\n');
    else ctx.out(Array.isArray(body) ? alertsTable(body, ctx.tz) : detail(body, ctx.tz));
    return 0;
  },
};
