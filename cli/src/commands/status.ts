import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { UsageError } from '../errors.js';
import { formatPercent, formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { PublicMaintenance, PublicStatus, PublicUptime } from '../types.js';

const USAGE = 'tidepool status [service] [--days <n>] [--json]';

/** Equal-weighted mean of the daily uptime values; `n/a` when the service has no uptime days. */
function average(uptime: PublicUptime, id: number): string {
  const days = uptime.services.find((s) => s.id === id)?.days ?? [];
  if (days.length === 0) return 'n/a';
  return formatPercent(days.reduce((sum, d) => sum + d.uptime_percent, 0) / days.length);
}

const window = (m: PublicMaintenance | null, tz: string): string =>
  m ? `${m.title} (${formatTime(m.starts_at, tz)} to ${formatTime(m.ends_at, tz)})` : 'none';

export const statusCommand: Command = {
  name: 'status',
  summary: 'Show public service status and uptime (default 90 days)',
  usage: USAGE,
  async run(ctx) {
    // main parses leniently and drops unknown options, so check them in our own strict parse of argv.
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          json: { type: 'boolean' },
          days: { type: 'string' },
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
    // positionals[0] is the command name itself; ctx.args would hold the value of --days.
    const rest = parsed.positionals.slice(1);
    if (rest.length > 1) throw new UsageError(`usage: ${USAGE}`);
    let days: number | undefined;
    const rawDays = parsed.values.days;
    if (rawDays !== undefined) {
      days = /^[1-9]\d*$/.test(rawDays) ? Number(rawDays) : NaN;
      if (!(days <= 90)) throw new UsageError(`--days must be an integer from 1 to 90\nusage: ${USAGE}`);
    }
    const json = parsed.values.json === true;
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });

    let serviceId: number | undefined;
    if (rest[0] !== undefined) {
      try {
        serviceId = (await resolveService(client, rest[0])).id;
      } catch (e) {
        if (e instanceof UsageError) {
          ctx.err(`error: ${e.message}\n`);
          return 1;
        }
        throw e;
      }
    }

    const [status, uptime]: [PublicStatus, PublicUptime] = await Promise.all([
      client.getPublicStatus(),
      client.getPublicUptime(days),
    ]);
    if (json) {
      ctx.out(JSON.stringify({ status, uptime }, null, 2) + '\n');
      return 0;
    }

    if (serviceId !== undefined) {
      const s = status.services.find((x) => x.id === serviceId);
      if (!s) {
        ctx.err(`error: ${rest[0]}: not in public status\n`);
        return 1;
      }
      ctx.out(
        `Service      ${s.name} (#${s.id})\n` +
          `Status       ${s.status}\n` +
          `${`Uptime ${uptime.days}d`.padEnd(13)}${average(uptime, s.id)}\n` +
          `Maintenance  ${window(s.active_maintenance, ctx.tz)}\n` +
          `Next         ${window(s.next_maintenance, ctx.tz)}\n`,
      );
      return 0;
    }

    if (status.services.length === 0) {
      ctx.out('no services\n');
      return 0;
    }
    const rows = status.services.map((s) => ({
      service: s.name,
      status: s.status,
      maintenance: s.active_maintenance
        ? `${s.active_maintenance.title} (until ${formatTime(s.active_maintenance.ends_at, ctx.tz)})`
        : '',
      uptime: average(uptime, s.id),
    }));
    ctx.out(
      table(rows, [
        { header: 'SERVICE', key: 'service' },
        { header: 'STATUS', key: 'status' },
        { header: 'MAINTENANCE', key: 'maintenance' },
        { header: `UPTIME ${uptime.days}D`, key: 'uptime' },
      ]),
    );
    return 0;
  },
};
