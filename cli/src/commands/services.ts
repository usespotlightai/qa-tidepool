import { parseArgs } from 'node:util';
import { createClient, type Client } from '../client.js';
import type { Command, Context } from '../commands.js';
import { UsageError } from '../errors.js';
import { table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { Service } from '../types.js';

const USAGES = {
  list: 'tidepool services list [--archived] [--json]',
  archive: 'tidepool services archive <name|id> [--json]',
  unarchive: 'tidepool services unarchive <name|id> [--json]',
};
type Sub = keyof typeof USAGES;

const USAGE = ['Usage: tidepool services <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

type Handler = (ctx: Context, client: Client, positionals: string[], json: boolean, archived: boolean) => Promise<number>;

const show = (s: Service) => `${s.name} (id ${s.id})`;

const list: Handler = async (ctx, client, positionals, json, archived) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.list}`);
  // With archived=true the API returns every service, so keep only the archived ones here.
  const services = archived ? (await client.listServices({ archived: true })).filter((s) => s.archived_at !== null) : await client.listServices();
  if (json) ctx.out(JSON.stringify(services, null, 2) + '\n');
  else if (services.length === 0) ctx.out(archived ? 'no archived services\n' : 'no services\n');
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

const handlers: Record<Sub, Handler> = { list, archive: toggle('archive'), unarchive: toggle('unarchive') };

const isSub = (s: string): s is Sub => Object.hasOwn(handlers, s);

export const servicesCommand: Command = {
  name: 'services',
  summary: 'List services, and archive or unarchive one',
  usage: 'tidepool services <list|archive|unarchive>',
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
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : 'invalid arguments'}\nusage: ${USAGES[sub]}`);
    }
    const { values } = parsed;
    if (sub !== 'list' && values.archived !== undefined) throw new UsageError(`unknown option --archived\nusage: ${USAGES[sub]}`);
    // positionals[0] is "services", [1] the subcommand.
    const rest = parsed.positionals.slice(2);
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    return handlers[sub](ctx, client, rest, values.json === true, values.archived === true);
  },
};
