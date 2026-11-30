import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { parseWhen } from '../dates.js';
import { UsageError } from '../errors.js';

const USAGE_LINE =
  'tidepool export incidents --from <date|ISO> --to <date|ISO> [--team <name>] [--service <id>]';
const USAGE = ['Usage: tidepool export <subcommand> [options]', '', USAGE_LINE, ''].join('\n');
export const exportCommand: Command = {
  name: 'export',
  summary: 'Export data as CSV',
  usage: USAGE_LINE,
  async run(ctx) {
    const sub = parseArgs({
      args: ctx.argv,
      options: { url: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      strict: false,
    }).positionals[1];
    if (sub === undefined) {
      ctx.out(USAGE);
      return 0;
    }
    if (sub !== 'incidents') {
      ctx.err(`error: unknown subcommand "${sub}"\n${USAGE}`);
      return 2;
    }
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          from: { type: 'string' },
          to: { type: 'string' },
          team: { type: 'string' },
          service: { type: 'string' },
          url: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${USAGE_LINE}`);
    }
    const { values, positionals } = parsed;
    if (positionals.length > 2) throw new UsageError(`unexpected argument "${positionals[2]}"\nusage: ${USAGE_LINE}`);
    const from = parseWhen('from', values.from, 'start', USAGE_LINE);
    const to = parseWhen('to', values.to, 'end', USAGE_LINE);
    if (from > to) throw new UsageError('--from must not be after --to');
    if (values.team !== undefined && values.team.trim() === '') throw new UsageError('--team must not be empty');
    if (values.service !== undefined && !/^[1-9]\d*$/.test(values.service)) {
      throw new UsageError(`--service must be a positive integer service id: "${values.service}"`);
    }
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const csv = await client.exportIncidentsCsv({
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      ...(values.team !== undefined ? { team: values.team } : {}),
      ...(values.service !== undefined ? { service_id: Number(values.service) } : {}),
    });
    ctx.out(csv);
    return 0;
  },
};
