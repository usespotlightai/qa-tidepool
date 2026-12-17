import { parseArgs } from 'node:util';
import { createClient, type Client } from '../client.js';
import type { Command, Context } from '../commands.js';
import { readConfirmation } from '../confirm.js';
import { resolveBound } from '../dates.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';
import { WEBHOOK_EVENT_TYPES, type WebhookEventType, type WebhookSubscription, type DeliveryStatus } from '../types.js';

const USAGES = {
  list: 'tidepool webhooks list [--service <id|name>] [--paused] [--json]',
  create:
    'tidepool webhooks create --target <url> --events <comma list> [--service <id|name>] [--description <text>] [--secret <s>] [--json]',
  update:
    'tidepool webhooks update <id> [--target <url>] [--events <comma list>] [--description <text>] [--service <id|name>|--no-service] [--json]',
  pause: 'tidepool webhooks pause <id> [--json]',
  resume: 'tidepool webhooks resume <id> [--json]',
  delete: 'tidepool webhooks delete <id> [--yes] [--json]',
  deliveries:
    'tidepool webhooks deliveries <id> [--status pending|succeeded|failed] [--event <type>] [--since <duration|date>] [--limit <1-200>] [--attempts] [--json]',
  redeliver: 'tidepool webhooks redeliver <id> <delivery-id> [--json]',
  ping: 'tidepool webhooks ping <id> [--json]',
};
type Sub = keyof typeof USAGES;

const USAGE = ['Usage: tidepool webhooks <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

type Values = { service?: string; 'no-service'?: boolean; paused?: boolean; target?: string; events?: string; description?: string; secret?: string; yes?: boolean; status?: string; event?: string; since?: string; limit?: string; attempts?: boolean };
type Handler = (ctx: Context, client: Client, positionals: string[], json: boolean, values: Values) => Promise<number>;

/** Option keys each subcommand accepts besides --json/--url (the API base, global). A new subcommand adds an entry here. */
const OPTION_KEYS: Record<Sub, string[]> = {
  list: ['service', 'paused'],
  create: ['target', 'events', 'service', 'description', 'secret'],
  update: ['target', 'events', 'description', 'service', 'no-service'],
  pause: [],
  resume: [],
  delete: ['yes'],
  deliveries: ['status', 'event', 'since', 'limit', 'attempts'],
  redeliver: [],
  ping: [],
};
const ALL_KEYS = ['service', 'no-service', 'paused', 'target', 'events', 'description', 'secret', 'yes', 'status', 'event', 'since', 'limit', 'attempts'] as const;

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

const update: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.update} (id must be a positive integer)`);
  const id = parseId(positionals[0], USAGES.update);
  const noService = values['no-service'] === true;
  if (values.service !== undefined && noService) throw new UsageError(`--service and --no-service cannot be used together\nusage: ${USAGES.update}`);
  if (values.target === undefined && values.events === undefined && values.description === undefined && values.service === undefined && !noService) {
    throw new UsageError(`give at least one of --target, --events, --description, --service, --no-service\nusage: ${USAGES.update}`);
  }
  if (values.target !== undefined) checkUrl(values.target);
  const events = values.events === undefined ? undefined : parseEvents(values.events);
  const service = values.service === undefined ? undefined : await resolveService(client, values.service);
  const w = await client.updateWebhook(id, {
    ...(values.target !== undefined ? { url: values.target } : {}),
    ...(events !== undefined ? { event_types: events } : {}),
    ...(service ? { service_id: service.id } : noService ? { service_id: null } : {}),
    ...(values.description !== undefined ? { description: values.description } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(w, null, 2) + '\n');
    return 0;
  }
  let serviceName: string;
  if (w.service_id === null) serviceName = 'all';
  else if (service?.id === w.service_id) serviceName = service.name;
  else serviceName = (await client.listServices()).find((s) => s.id === w.service_id)?.name ?? `#${w.service_id}`;
  ctx.out(`updated webhook ${w.id}\n` + detail(w, serviceName));
  return 0;
};

const STATUSES: readonly DeliveryStatus[] = ['pending', 'succeeded', 'failed'];

function parseId(raw: string | undefined, usage: string): number {
  if (raw === undefined || !/^[1-9]\d*$/.test(raw)) throw new UsageError(`usage: ${usage} (ids must be positive integers)`);
  return Number(raw);
}

const deliveries: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.deliveries} (id must be a positive integer)`);
  const id = parseId(positionals[0], USAGES.deliveries);
  const status = values.status;
  if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
    throw new UsageError(`unknown status "${status}"; allowed: ${STATUSES.join(', ')}`);
  }
  const eventTypes: string[] = [...WEBHOOK_EVENT_TYPES, 'webhook.ping'];
  if (values.event !== undefined && !eventTypes.includes(values.event)) {
    throw new UsageError(`unknown event "${values.event}"; allowed: ${eventTypes.join(', ')}`);
  }
  let limit: number | undefined;
  if (values.limit !== undefined) {
    limit = /^\d+$/.test(values.limit) ? Number(values.limit) : NaN;
    if (!(limit >= 1 && limit <= 200)) throw new UsageError(`--limit must be an integer from 1 to 200: "${values.limit}"`);
  }
  let since: string | undefined;
  if (values.since !== undefined) {
    try {
      since = new Date(resolveBound('since', values.since, 'start', ctx.now())!).toISOString();
    } catch (e) {
      if (e instanceof UsageError) throw new UsageError(`${e.message}\nusage: ${USAGES.deliveries}`);
      throw e;
    }
  }
  const items = await client.listWebhookDeliveries(id, {
    ...(status !== undefined ? { status: status as DeliveryStatus } : {}),
    ...(values.event !== undefined ? { event_type: values.event } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(items, null, 2) + '\n');
    return 0;
  }
  if (items.length === 0) {
    ctx.out('no deliveries\n');
    return 0;
  }
  const rows = items.map((d) => {
    const last = d.attempts[d.attempts.length - 1];
    return {
      id: String(d.id),
      event: d.event.type,
      status: d.status,
      attempts: String(d.attempt_count),
      code: last?.status_code != null ? String(last.status_code) : '-',
      duration: last ? `${last.duration_ms}ms` : '-',
      error: last?.error ?? '-',
      time: formatTime(d.created_at, ctx.tz),
    };
  });
  const columns = [
    { header: 'ID', key: 'id' },
    { header: 'EVENT', key: 'event' },
    { header: 'STATUS', key: 'status' },
    { header: 'ATTEMPTS', key: 'attempts' },
    { header: 'CODE', key: 'code' },
    { header: 'DURATION', key: 'duration' },
    { header: 'ERROR', key: 'error' },
    { header: 'TIME', key: 'time' },
  ] as const;
  if (values.attempts !== true) {
    ctx.out(table(rows, [...columns]));
    return 0;
  }
  // table() output is one line per row, header first; interleave the attempt lines after each row.
  const lines = table(rows, [...columns]).split('\n');
  let out = lines[0] + '\n';
  items.forEach((d, i) => {
    out += lines[i + 1] + '\n';
    for (const a of d.attempts) {
      out += `  #${a.attempt} ${formatTime(a.started_at, ctx.tz)} ${a.status_code ?? '-'} ${a.duration_ms}ms ${a.succeeded ? 'ok' : (a.error ?? 'error')}\n`;
    }
  });
  ctx.out(out);
  return 0;
};

const redeliver: Handler = async (ctx, client, positionals, json) => {
  if (positionals.length !== 2) throw new UsageError(`usage: ${USAGES.redeliver}`);
  const id = parseId(positionals[0], USAGES.redeliver);
  const deliveryId = parseId(positionals[1], USAGES.redeliver);
  try {
    const d = await client.redeliverWebhook(id, deliveryId);
    ctx.out(json ? JSON.stringify(d, null, 2) + '\n' : `${d.id}\n`);
    return 0;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      ctx.err(`error: webhook ${id} is paused; resume it with "tidepool webhooks resume ${id}" and try again\n`);
      return 1;
    }
    throw e;
  }
};

const ping: Handler = async (ctx, client, positionals, json) => {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.ping} (id must be a positive integer)`);
  const id = parseId(positionals[0], USAGES.ping);
  try {
    const result = await client.pingWebhook(id);
    const a = result.attempt;
    if (json) {
      ctx.out(JSON.stringify(result, null, 2) + '\n');
    } else if (a.succeeded) {
      ctx.out(`ping webhook ${id}: ${a.status_code} in ${a.duration_ms}ms\n`);
    } else {
      ctx.out(`ping webhook ${id}: failed (${a.status_code !== null ? `status ${a.status_code}` : (a.error ?? 'error')}, ${a.duration_ms}ms)\n`);
    }
    return a.succeeded ? 0 : 1;
  } catch (e) {
    if (e instanceof ApiError && e.status === 500) {
      ctx.err(`error: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
};

const del: Handler = async (ctx, client, positionals, json, values) => {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.delete}`);
  const id = parseId(positionals[0], USAGES.delete);

  if (values.yes !== true) {
    if (ctx.stdin.isTTY !== true) {
      throw new UsageError(`refusing to delete without confirmation: pass --yes`);
    }
    ctx.err(`Delete webhook ${id}? [y/N] `);
    const confirmed = await readConfirmation(ctx);
    if (!confirmed) {
      ctx.err('aborted\n');
      return 1;
    }
  }

  return apiErrors(ctx, async () => {
    await client.deleteWebhook(id);
    ctx.out(json ? JSON.stringify({ id }, null, 2) + '\n' : `deleted webhook ${id}\n`);
    return 0;
  });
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
const handlers: Record<Sub, Handler> = { list, create, update, pause: toggle('pause'), resume: toggle('resume'), 'delete': del, deliveries, redeliver, ping };

const isSub = (s: string): s is Sub => Object.hasOwn(handlers, s);

export const webhooksCommand: Command = {
  name: 'webhooks',
  summary: 'List, create, update, pause, resume and delete webhook subscriptions; view and redeliver deliveries; send a test ping',
  usage: 'tidepool webhooks <list|create|update|pause|resume|delete|deliveries|redeliver|ping>',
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
          service: { type: 'string' },
          'no-service': { type: 'boolean' },
          paused: { type: 'boolean' },
          target: { type: 'string' },
          events: { type: 'string' },
          description: { type: 'string' },
          secret: { type: 'string' },
          yes: { type: 'boolean', short: 'y' },
          status: { type: 'string' },
          event: { type: 'string' },
          since: { type: 'string' },
          limit: { type: 'string' },
          attempts: { type: 'boolean' },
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
