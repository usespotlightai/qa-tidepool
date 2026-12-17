import { parseArgs } from 'node:util';
import { createClient, type ChannelInput, type Client } from '../client.js';
import type { Command, Context } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { table } from '../format.js';
import type { Channel } from '../types.js';

const USAGES = {
  list: 'tidepool channels list --team <name> [--kind email|slack] [--json]',
  add: 'tidepool channels add --team <name> --kind email|slack (--address <email> | --webhook-url <url>) [--name <text>] [--json]',
  remove: 'tidepool channels remove --team <name> <id> [--json]',
  rename: 'tidepool channels rename --team <name> <id> <new name> [--json]',
};
type Sub = keyof typeof USAGES;

const USAGE = ['Usage: tidepool channels <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

type Values = { team?: string; kind?: string; address?: string; 'webhook-url'?: string; name?: string };
type Handler = (ctx: Context, client: Client, positionals: string[], json: boolean, values: Values) => Promise<number>;

/** Option keys each subcommand accepts besides --json/--url (the API base, global). A new subcommand adds an entry here. */
const OPTION_KEYS: Record<Sub, string[]> = {
  list: ['team', 'kind'],
  add: ['team', 'kind', 'address', 'webhook-url', 'name'],
  remove: ['team'],
  rename: ['team'],
};
const ALL_KEYS = ['team', 'kind', 'address', 'webhook-url', 'name'] as const;

/** API 400/404 messages are printed as given, minus the Slack webhook URL if one was sent. */
async function apiErrors(ctx: Context, secret: string | undefined, fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && [400, 404].includes(e.status)) {
      const message = secret ? e.message.split(secret).join('<redacted>') : e.message;
      ctx.err(`error: ${message}\n`);
      return 1;
    }
    throw e;
  }
}

function parseId(raw: string | undefined, usage: string): number {
  if (raw === undefined || !/^[1-9]\d*$/.test(raw)) throw new UsageError(`usage: ${usage} (id must be a positive integer)`);
  return Number(raw);
}

function requireTeam(values: Values, usage: string): string {
  if (values.team === undefined || values.team.trim() === '') throw new UsageError(`missing --team\nusage: ${usage}`);
  return values.team;
}

function targetOf(c: Channel): string {
  return c.kind === 'email' ? c.address : '(webhook set)';
}

function channelTable(channels: Channel[]): string {
  return table(
    channels.map((c) => ({ id: String(c.id), kind: c.kind, name: c.name, target: targetOf(c) })),
    [
      { header: 'ID', key: 'id' },
      { header: 'KIND', key: 'kind' },
      { header: 'NAME', key: 'name' },
      { header: 'TARGET', key: 'target' },
    ],
  );
}

function validateKind(kind: string | undefined): kind is 'email' | 'slack' | undefined {
  if (kind === undefined || kind === 'email' || kind === 'slack') return true;
  return false;
}

const list: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.list}`);
  const team = requireTeam(values, USAGES.list);
  if (!validateKind(values.kind)) throw new UsageError(`--kind must be email or slack\nusage: ${USAGES.list}`);
  const kind = values.kind as 'email' | 'slack' | undefined;
  const channels = await client.listChannels(team, kind !== undefined ? { kind } : undefined);
  if (json) ctx.out(JSON.stringify(channels, null, 2) + '\n');
  else if (channels.length === 0) {
    if (kind !== undefined) ctx.out(`no ${kind} channels for team ${team}; add one with tidepool channels add\n`);
    else ctx.out(`no channels for team ${team}; add one with tidepool channels add\n`);
  } else ctx.out(channelTable(channels));
  return 0;
};

function addInput(values: Values): ChannelInput {
  const usage = USAGES.add;
  const name = values.name !== undefined ? { name: values.name } : {};
  if (!validateKind(values.kind)) throw new UsageError(`--kind must be email or slack\nusage: ${usage}`);
  const kind = values.kind as 'email' | 'slack' | undefined;
  if (kind === undefined) throw new UsageError(`--kind must be email or slack\nusage: ${usage}`);
  // Never interpolate the --webhook-url value into a message: it is a secret.
  if (kind === 'email') {
    if (values['webhook-url'] !== undefined) throw new UsageError(`--webhook-url is only valid with --kind slack\nusage: ${usage}`);
    if (values.address === undefined) throw new UsageError(`--kind email needs --address\nusage: ${usage}`);
    return { kind: 'email', address: values.address, ...name };
  }
  if (values.address !== undefined) throw new UsageError(`--address is only valid with --kind email\nusage: ${usage}`);
  if (values['webhook-url'] === undefined) throw new UsageError(`--kind slack needs --webhook-url\nusage: ${usage}`);
  return { kind: 'slack', webhook_url: values['webhook-url'], ...name };
}

const add: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.add}`);
  const team = requireTeam(values, USAGES.add);
  const input = addInput(values);
  const created = await client.createChannel(team, input);
  ctx.out(json ? JSON.stringify(created, null, 2) + '\n' : channelTable([created]));
  return 0;
};

const remove: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.remove}`);
  const team = requireTeam(values, USAGES.remove);
  const id = parseId(positionals[0], USAGES.remove);
  await client.deleteChannel(team, id);
  ctx.out(json ? JSON.stringify({ id }, null, 2) + '\n' : `removed channel ${id}\n`);
  return 0;
};

const rename: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length < 2) throw new UsageError(`usage: ${USAGES.rename}`);
  const team = requireTeam(values, USAGES.rename);
  const id = parseId(positionals[0], USAGES.rename);
  const name = positionals.slice(1).join(' ');
  const updated = await client.renameChannel(team, id, name);
  ctx.out(json ? JSON.stringify(updated, null, 2) + '\n' : `renamed channel ${id} to ${name}\n`);
  return 0;
};

/** Add a subcommand: an entry here, in USAGES and in OPTION_KEYS. */
const handlers: Record<Sub, Handler> = { list, add, remove, rename };

const isSub = (s: string): s is Sub => Object.hasOwn(handlers, s);

export const channelsCommand: Command = {
  name: 'channels',
  summary: "List, add, rename and remove a team's notification channels",
  usage: 'tidepool channels <list|add|rename|remove>',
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
          team: { type: 'string' },
          kind: { type: 'string' },
          address: { type: 'string' },
          'webhook-url': { type: 'string' },
          name: { type: 'string' },
        },
        allowPositionals: true,
      });
    } catch {
      // The parser's message can quote an argument, which may be the Slack webhook URL; say only the usage.
      throw new UsageError(`invalid arguments\nusage: ${USAGES[sub]}`);
    }
    const { values } = parsed;
    // positionals[0] is "channels", [1] the subcommand.
    const rest = parsed.positionals.slice(2);
    const allowed = OPTION_KEYS[sub];
    const extra = ALL_KEYS.filter((k) => !allowed.includes(k) && values[k] !== undefined);
    if (extra.length > 0) throw new UsageError(`unknown option --${extra[0]}\nusage: ${USAGES[sub]}`);
    // --url stays the API base (read by main).
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    return apiErrors(ctx, values['webhook-url'], () => handlers[sub](ctx, client, rest, values.json === true, values));
  },
};
