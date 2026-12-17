import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command, Context } from '../commands.js';
import { parseWhen } from '../dates.js';
import { UsageError } from '../errors.js';
import type { IncidentStatus } from '../types.js';

const USAGE_LINE =
  'tidepool export incidents --from <date|ISO> --to <date|ISO> [--team <name>] [--service <id>] [--severity SEV1..SEV4]... [--status triggered|acknowledged|resolved]...';
const SEVERITIES: string[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const STATUSES: IncidentStatus[] = ['triggered', 'acknowledged', 'resolved'];
const ID_USAGE_LINE = 'tidepool export <id> [--format json|md] [--out|--output <file>]  (export one incident)';
const USAGE = ['Usage: tidepool export <subcommand> [options]', '', USAGE_LINE, ID_USAGE_LINE, ''].join('\n');

async function runIncident(ctx: Context, id: number): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: ctx.argv,
      options: {
        format: { type: 'string' },
        out: { type: 'string' },
        output: { type: 'string' },
        url: { type: 'string' },
        tz: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (e) {
    throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${ID_USAGE_LINE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length > 2) throw new UsageError(`unexpected argument "${positionals[2]}"\nusage: ${ID_USAGE_LINE}`);
  const format = values.format ?? 'json';
  if (format !== 'json' && format !== 'md') {
    throw new UsageError(`--format must be json or md: "${format}"\nusage: ${ID_USAGE_LINE}`);
  }
  if (values.out !== undefined && values.output !== undefined) {
    throw new UsageError(`--out and --output are the same option; use one\nusage: ${ID_USAGE_LINE}`);
  }
  const outFile = values.out ?? values.output;
  if (outFile === '') throw new UsageError(`--${values.out !== undefined ? 'out' : 'output'} must not be empty`);
  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  // Fetch before writing, so an API error never truncates an existing --out file.
  const body = format === 'md' ? await client.exportIncident(id, 'md') : `${JSON.stringify(await client.exportIncident(id, 'json'), null, 2)}\n`;
  if (outFile !== undefined) await ctx.writeFile(outFile, body);
  else ctx.out(body);
  return 0;
}

export const exportCommand: Command = {
  name: 'export',
  summary: 'Export incidents as CSV, or one incident as JSON or Markdown',
  usage: `${USAGE_LINE}\n${ID_USAGE_LINE}`,
  // Keep in step with the dispatch in run; `<id>` is not completed.
  subcommands: ['incidents'],
  async run(ctx) {
    const sub = parseArgs({
      args: ctx.argv,
      options: { url: { type: 'string' }, tz: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      strict: false,
    }).positionals[1];
    if (sub === undefined) {
      ctx.out(USAGE);
      return 0;
    }
    if (/^[1-9]\d*$/.test(sub)) return runIncident(ctx, Number(sub));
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
          severity: { type: 'string', multiple: true },
          status: { type: 'string', multiple: true },
          url: { type: 'string' },
          tz: { type: 'string' },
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
    const severity: string[] = [];
    for (const s of values.severity ?? []) {
      if (!SEVERITIES.includes(s)) throw new UsageError(`invalid --severity "${s}"; allowed: ${SEVERITIES.join(', ')}`);
      if (!severity.includes(s)) severity.push(s);
    }
    const status: IncidentStatus[] = [];
    for (const s of values.status ?? []) {
      const known = STATUSES.find((k) => k === s);
      if (known === undefined) throw new UsageError(`invalid --status "${s}"; allowed: ${STATUSES.join(', ')}`);
      if (!status.includes(known)) status.push(known);
    }
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const csv = await client.exportIncidentsCsv({
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      ...(values.team !== undefined ? { team: values.team } : {}),
      ...(values.service !== undefined ? { service_id: Number(values.service) } : {}),
      ...(severity.length > 0 ? { severity } : {}),
      ...(status.length > 0 ? { status } : {}),
    });
    ctx.out(csv);
    return 0;
  },
};
