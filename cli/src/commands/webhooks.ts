import { parseArgs } from 'node:util';
import { createClient, type Client } from '../client.js';
import type { Command, Context } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { table } from '../format.js';
import { resolveService } from '../resolve.js';
import { WEBHOOK_EVENT_TYPES, type WebhookEventType, type WebhookSubscription } from '../types.js';

const USAGES = {
  list: 'tidepool webhooks list [--service <id|name>] [--paused] [--json]',
  create:
    'tidepool webhooks create --target <url> --events <comma list> [--service <id|name>] [--description <text>] [--secret <s>] [--json]',
  pause: 'tidepool webhooks pause <id> [--json]',
  resume: 'tidepool webhooks resume <id> [--json]',
};
type Sub = keyof typeof USAGES;

const USAGE = ['Usage: tidepool webhooks <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

type Values = { service?: string; paused?: boolean; target?: string; events?: string; description?: string; secret?: string };
type Handler = (ctx: Context, client: Client, positionals: string[], json: boolean, values: Values) => Promise<number>;

/** Option keys each subcommand accepts besides --json/--url (the API base, global). A new subcommand adds an entry here. */
const OPTION_KEYS: Record<Sub, string[]> = {
  list: ['service', 'paused'],
  create: ['target', 'events', 'service', 'description', 'secret'],
  pause: [],
  resume: [],
};
const ALL_KEYS = ['service', 'paused', 'target', 'events', 'description', 'secret'] as const;

/** API 400/404/409 messages are printed as given. */
async function apiErrors(ctx: Context, fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && [400, 404, 409].includes(e.status)) {
      ctx.err(`error: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

function detail(w: WebhookSubscription, serviceName: string): string {
  return (
    `ID           ${w.id}\n` +
    `URL          ${w.url}\n` +
    `Events       ${w.event_types.join(', ')}\n` +
    `Service      ${serviceName}\n` +
    `Paused       ${w.paused ? 'yes' : 'no'}\n` +
    `Description  ${w.description}\n`
  );
}

const list: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.list}`);
  const service = values.service === undefined ? undefined : await resolveService(client, values.service);
  const hooks = await client.listWebhooks({
    ...(service ? { service_id: service.id } : {}),
    ...(values.paused ? { paused: true } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(hooks, null, 2) + '\n');
  } else if (hooks.length === 0) {
    ctx.out('no webhooks\n');
  } else {
    const names = new Map((await client.listServices()).map((s) => [s.id, s.name]));
    ctx.out(
      table(
        hooks.map((w) => ({
          id: String(w.id),
          url: w.url,
          events: w.event_types.join(','),
          service: w.service_id === null ? 'all' : (names.get(w.service_id) ?? `#${w.service_id}`),
          paused: w.paused ? 'yes' : 'no',
        })),
        [
          { header: 'ID', key: 'id' },
          { header: 'URL', key: 'url' },
          { header: 'EVENTS', key: 'events' },
          { header: 'SERVICE', key: 'service' },
          { header: 'PAUSED', key: 'paused' },
        ],
      ),
    );
  }
  return 0;
};

function parseEvents(raw: string): WebhookEventType[] {
  const names = [...new Set(raw.split(',').map((s) => s.trim()).filter((s) => s !== ''))];
  if (names.length === 0) throw new UsageError(`--events must name at least one event; allowed: ${WEBHOOK_EVENT_TYPES.join(', ')}`);
  const known = WEBHOOK_EVENT_TYPES as readonly string[];
  const bad = names.filter((n) => !known.includes(n));
  if (bad.length > 0) {
    throw new UsageError(`unknown event ${bad.map((b) => `"${b}"`).join(', ')}; allowed: ${WEBHOOK_EVENT_TYPES.join(', ')}`);
  }
  return names as WebhookEventType[];
}

function checkUrl(raw: string): void {
  let ok = false;
  try {
    const u = new URL(raw);
    ok = u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    // not a URL
  }
  if (!ok) throw new UsageError(`--target must be an http or https URL: "${raw}"`);
}

const create: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 0) throw new UsageError(`usage: ${USAGES.create}`);
  if (values.target === undefined) throw new UsageError(`missing --target\nusage: ${USAGES.create}`);
  if (values.events === undefined) throw new UsageError(`missing --events\nusage: ${USAGES.create}`);
  checkUrl(values.target);
  const events = parseEvents(values.events);
  const service = values.service === undefined ? undefined : await resolveService(client, values.service);
  const w = await client.createWebhook({
    url: values.target,
    event_types: events,
    ...(service ? { service_id: service.id } : {}),
    ...(values.description !== undefined ? { description: values.description } : {}),
    ...(values.secret !== undefined ? { secret: values.secret } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(w, null, 2) + '\n');
  } else {
    ctx.out(detail(w, service ? service.name : w.service_id === null ? 'all' : `#${w.service_id}`) + `Secret       ${w.secret}\n`);
    ctx.err('Save this secret now; it will not be shown again.\n');
  }
  return 0;
};

function toggle(sub: 'pause' | 'resume'): Handler {
  return async (ctx, client, positionals, json) => {
    const raw = positionals[0];
    if (positionals.length !== 1 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
      throw new UsageError(`usage: ${USAGES[sub]} (id must be a positive integer)`);
    }
    const w = await (sub === 'pause' ? client.pauseWebhook(Number(raw)) : client.resumeWebhook(Number(raw)));
    ctx.out(json ? JSON.stringify(w, null, 2) + '\n' : `${sub === 'pause' ? 'paused' : 'resumed'} webhook ${w.id}\n`);
    return 0;
  };
}

/** Add a subcommand: an entry here, in USAGES and in OPTION_KEYS. */
const handlers: Record<Sub, Handler> = { list, create, pause: toggle('pause'), resume: toggle('resume') };

const isSub = (s: string): s is Sub => Object.hasOwn(handlers, s);

export const webhooksCommand: Command = {
  name: 'webhooks',
  summary: 'List, create, pause and resume webhook subscriptions',
  usage: 'tidepool webhooks <list|create|pause|resume>',
  async run(ctx) {
    // main parses leniently (an option value would leak into ctx.args), so use our own strict parse.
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
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean' },
          service: { type: 'string' },
          paused: { type: 'boolean' },
          target: { type: 'string' },
          events: { type: 'string' },
          description: { type: 'string' },
          secret: { type: 'string' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${USAGES[sub]}`);
    }
    const { values } = parsed;
    // positionals[0] is "webhooks", [1] the subcommand.
    const rest = parsed.positionals.slice(2);
    const allowed = OPTION_KEYS[sub];
    const extra = ALL_KEYS.filter((k) => !allowed.includes(k) && values[k] !== undefined);
    if (extra.length > 0) throw new UsageError(`unknown option --${extra[0]}\nusage: ${USAGES[sub]}`);
    // --url stays the API base (read by main); the webhook destination is --target.
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    return apiErrors(ctx, () => handlers[sub](ctx, client, rest, values.json === true, values));
  },
};
