import { parseArgs } from 'node:util';
import { createClient, type Client, type ServiceUpdate } from '../client.js';
import type { Command, Context } from '../commands.js';
import { UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { Service, ServiceStats } from '../types.js';

const USAGES = {
  list: 'tidepool services list [--archived] [--team <name>] [--search <text>] [--sort name] [--json]',
  create: 'tidepool services create <name> --team <team> [--json]',
  archive: 'tidepool services archive <name|id> [--json]',
  unarchive: 'tidepool services unarchive <name|id> [--json]',
  show: 'tidepool services show <name|id> [--json]',
  update: 'tidepool services update <name|id> [--name <n>] [--team <t>] [--priority 1-5] [--slo <90-99.999>] [--escalation-timeout <minutes>] [--json]',
};
type Sub = keyof typeof USAGES;

const USAGE = ['Usage: tidepool services <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

type Handler = (ctx: Context, client: Client, positionals: string[], json: boolean, filters: ListFilters, updates: Updates) => Promise<number>;

type ListFilters = { archived: boolean; team: string | undefined; search: string | undefined; sort: string | undefined };

type Updates = { name?: string; team?: string; priority?: string; slo?: string; escalationTimeout?: string };

const show = (s: Service) => `${s.name} (id ${s.id})`;

const list: Handler = async (ctx, client, positionals, json, { archived, team, search, sort }) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.list}`);
  const ownerTeam = team?.trim();
  if (ownerTeam === '') throw new UsageError(`--team must not be empty\nusage: ${USAGES.list}`);
  const q = search?.trim();
  if (q === '') throw new UsageError(`--search must not be empty\nusage: ${USAGES.list}`);
  if (sort !== undefined && sort !== 'name') throw new UsageError(`--sort must be "name"\nusage: ${USAGES.list}`);
  // With archived=true the API returns every service, so keep only the archived ones here.
  const services = archived ? (await client.listServices({ archived: true, ownerTeam, q, sort })).filter((s) => s.archived_at !== null) : await client.listServices({ ownerTeam, q, sort });
  if (json) ctx.out(JSON.stringify(services, null, 2) + '\n');
  else if (services.length === 0) ctx.out(`no ${archived ? 'archived ' : ''}services${ownerTeam === undefined ? '' : ` for team "${ownerTeam}"`}${q === undefined ? '' : ` matching "${q}"`}\n`);
  else
    ctx.out(
      table(
        services.map((s) => ({ id: String(s.id), name: s.name, team: s.owner_team, archived: s.archived_at?.slice(0, 10) ?? '' })),
        [
          { header: 'ID', key: 'id' },
          { header: 'NAME', key: 'name' },
          { header: 'TEAM', key: 'team' },
          { header: 'ARCHIVED', key: 'archived' },
        ],
      ),
    );
  return 0;
};

function toggle(sub: 'archive' | 'unarchive'): Handler {
  return async (ctx, client, positionals, json) => {
    const [ref] = positionals;
    if (positionals.length !== 1 || ref === undefined) throw new UsageError(`usage: ${USAGES[sub]}`);
    const service = await resolveService(client, ref, { includeArchived: true });
    const isArchived = service.archived_at !== null;
    // Both API endpoints are idempotent; skip the call when there is nothing to do.
    if (isArchived === (sub === 'archive')) {
      ctx.out(json ? JSON.stringify(service, null, 2) + '\n' : `${service.name} is ${sub === 'archive' ? 'already archived' : 'not archived'}\n`);
      return 0;
    }
    const updated = await (sub === 'archive' ? client.archiveService(service.id) : client.unarchiveService(service.id));
    ctx.out(json ? JSON.stringify(updated, null, 2) + '\n' : `${sub}d ${show(updated)}\n`);
    return 0;
  };
}

const showCmd: Handler = async (ctx, client, positionals, json) => {
  const [ref] = positionals;
  if (positionals.length !== 1 || ref === undefined) throw new UsageError(`usage: ${USAGES.show}`);
  const service = await resolveService(client, ref, { includeArchived: true });
  const stats = await client.getServiceStats(service.id);

  if (json) {
    ctx.out(JSON.stringify({ service, stats }, null, 2) + '\n');
    return 0;
  }

  const archived = service.archived_at === null ? '-' : service.archived_at.slice(0, 10);
  const { open, created, last_resolved } = stats;
  const severities = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;
  const severityList = severities.map((s) => `${s} ${open.by_severity[s]}`).join(', ');
  const lastResolved = last_resolved ? `#${last_resolved.id} ${formatTime(last_resolved.resolved_at, ctx.tz)}` : '-';

  ctx.out(
    `${service.name} (id ${service.id})\n` +
      `Owner team           ${service.owner_team}\n` +
      `Priority             ${service.priority}\n` +
      `Escalation timeout   ${service.escalation_timeout_minutes} minutes\n` +
      `Archived             ${archived}\n` +
      `Open incidents       ${open.total}  (${severityList})\n` +
      `Created 7d / 30d     ${created.last_7_days} / ${created.last_30_days}\n` +
      `Last resolved        ${lastResolved}\n`,
  );
  return 0;
};

const create: Handler = async (ctx, client, positionals, json, _filters, updates) => {
  const [name] = positionals;
  if (positionals.length !== 1 || name === undefined) throw new UsageError(`usage: ${USAGES.create}`);
  const trimmedName = name.trim();
  if (trimmedName === '') throw new UsageError(`usage: ${USAGES.create}`);
  const ownerTeam = updates.team?.trim();
  if (ownerTeam === undefined || ownerTeam === '') throw new UsageError(`usage: ${USAGES.create}`);
  const service = await client.createService({ name: trimmedName, owner_team: ownerTeam });
  ctx.out(json ? JSON.stringify(service, null, 2) + '\n' : `created ${show(service)}\n`);
  return 0;
};

const OPTION_NAMES = ['--name', '--team', '--priority', '--slo', '--escalation-timeout'];

const update: Handler = async (ctx, client, positionals, json, _filters, updates) => {
  const [ref] = positionals;
  if (positionals.length !== 1 || ref === undefined) throw new UsageError(`usage: ${USAGES.update}`);
  const usage = `usage: ${USAGES.update}`;
  const patch: ServiceUpdate = {};
  const text = (flag: string, value: string | undefined) => {
    const v = value?.trim();
    if (v === '') throw new UsageError(`${flag} must not be empty\n${usage}`);
    return v;
  };
  // The API owns the limits; only reject values that cannot be sent as numbers.
  const num = (flag: string, value: string | undefined) => {
    if (value === undefined) return undefined;
    const n = value.trim() === '' ? NaN : Number(value);
    if (!Number.isFinite(n)) throw new UsageError(`${flag} must be a number\n${usage}`);
    return n;
  };
  const fields = {
    name: text('--name', updates.name),
    owner_team: text('--team', updates.team),
    priority: num('--priority', updates.priority),
    slo_target: num('--slo', updates.slo),
    escalation_timeout_minutes: num('--escalation-timeout', updates.escalationTimeout),
  };
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) Object.assign(patch, { [k]: v });
  if (Object.keys(patch).length === 0) throw new UsageError(`at least one of ${OPTION_NAMES.join(', ')} is required\n${usage}`);
  const service = await resolveService(client, ref, { includeArchived: true });
  const updated = await client.updateService(service.id, patch);
  ctx.out(json ? JSON.stringify(updated, null, 2) + '\n' : `updated ${show(updated)}\n`);
  return 0;
};

const handlers: Record<Sub, Handler> = { list, create, archive: toggle('archive'), unarchive: toggle('unarchive'), show: showCmd, update };

const isSub = (s: string): s is Sub => Object.hasOwn(handlers, s);

export const servicesCommand: Command = {
  name: 'services',
  summary: 'List services, create, show details, update, and archive or unarchive one',
  usage: 'tidepool services <list|create|show|update|archive|unarchive>',
  subcommands: Object.keys(USAGES),
  async run(ctx) {
    // main parses leniently (an option value would leak into ctx.args), so use our own strict parse.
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
    if (!isSub(sub)) {
      ctx.err(`error: unknown subcommand "${sub}"\n${USAGE}`);
      return 2;
    }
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
          archived: { type: 'boolean' },
          team: { type: 'string' },
          search: { type: 'string' },
          sort: { type: 'string' },
          name: { type: 'string' },
          priority: { type: 'string' },
          slo: { type: 'string' },
          'escalation-timeout': { type: 'string' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : 'invalid arguments'}\nusage: ${USAGES[sub]}`);
    }
    const { values } = parsed;
    if (sub !== 'list' && values.archived !== undefined) throw new UsageError(`unknown option --archived\nusage: ${USAGES[sub]}`);
    if (sub !== 'list' && sub !== 'create' && sub !== 'update' && values.team !== undefined) throw new UsageError(`unknown option --team\nusage: ${USAGES[sub]}`);
    if (sub !== 'list' && values.search !== undefined) throw new UsageError(`unknown option --search\nusage: ${USAGES[sub]}`);
    if (sub !== 'list' && values.sort !== undefined) throw new UsageError(`unknown option --sort\nusage: ${USAGES[sub]}`);
    if (sub !== 'update') {
      for (const [flag, v] of [['name', values.name], ['priority', values.priority], ['slo', values.slo], ['escalation-timeout', values['escalation-timeout']]])
        if (v !== undefined) throw new UsageError(`unknown option --${flag}\nusage: ${USAGES[sub]}`);
    }
    // positionals[0] is "services", [1] the subcommand.
    const rest = parsed.positionals.slice(2);
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    return handlers[sub](ctx, client, rest, values.json === true, { archived: values.archived === true, team: values.team, search: values.search, sort: values.sort }, {
      name: values.name,
      team: values.team,
      priority: values.priority,
      slo: values.slo,
      escalationTimeout: values['escalation-timeout'],
    });
  },
};
