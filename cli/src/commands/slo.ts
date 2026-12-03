import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatDuration, formatPercent, formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { SloReport } from '../types.js';

const USAGE = 'tidepool slo [service] [--json]';

const burn = (v: number | null): string => (v === null || !Number.isFinite(v) ? 'n/a' : `${v.toFixed(2)}x`);
const left = (remaining: number): string =>
  remaining < 0 ? `over by ${formatDuration(remaining)}` : formatDuration(remaining);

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
    const rest = ctx.args;
    if (rest.length > 1) throw new UsageError(`usage: ${USAGE}`);
    const json = parsed.values.json === true;
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });

    if (rest[0] === undefined) {
      const reports = await client.getSlo();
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
    let report;
    try {
      report = await client.getServiceSlo(svc.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: ${svc.name}: ${e.message}\n`);
        return 1;
      }
      throw e;
    }
    ctx.out(json ? JSON.stringify(report, null, 2) + '\n' : detail(report, ctx.tz));
    return 0;
  },
};
