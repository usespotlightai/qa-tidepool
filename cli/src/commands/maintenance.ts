import { parseArgs } from 'node:util';
import { createClient, type Client } from '../client.js';
import type { Command, Context } from '../commands.js';
import { readConfirmation } from '../confirm.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { parseWhen } from '../dates.js';
import { resolveService } from '../resolve.js';
import type { MaintenanceState, MaintenanceWindow } from '../types.js';

const USAGES = {
  list: 'tidepool maintenance list [service] [--state scheduled|active|completed|canceled] [--json]',
  create:
    'tidepool maintenance create <service> --title <t> --start <iso> --end <iso> [--description <d>] [--json]',
  edit: 'tidepool maintenance edit <id> [--title <t>] [--start <iso>] [--end <iso>] [--description <d>] [--json]',
  cancel: 'tidepool maintenance cancel <id> [--yes] [--json]',
  overlaps: 'tidepool maintenance overlaps --from <date|iso> --to <date|iso> [--service <id|name>] [--json]',
};
const STATES: MaintenanceState[] = ['scheduled', 'active', 'completed', 'canceled'];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const USAGE = ['Usage: tidepool maintenance <subcommand> [options]', '', ...Object.values(USAGES), ''].join('\n');

function detail(w: MaintenanceWindow, tz: string): string {
  return (
    `ID           ${w.id}\n` +
    `Service      #${w.service_id}\n` +
    `Title        ${w.title}\n` +
    `Description  ${w.description}\n` +
    `Start        ${formatTime(w.starts_at, tz)}\n` +
    `End          ${formatTime(w.ends_at, tz)}\n` +
    `State        ${w.state}\n`
  );
}

async function renderWindows(ctx: Context, client: Client, windows: MaintenanceWindow[], service?: { id: number; name: string }): Promise<string> {
  if (windows.length === 0) return 'no overlapping maintenance windows\n';
  const names = service
    ? new Map([[service.id, service.name]])
    : new Map((await client.listServices()).map((s) => [s.id, s.name]));
  return table(
    windows.map((w) => ({
      id: String(w.id),
      service: names.get(w.service_id) ?? `#${w.service_id}`,
      title: w.title,
      start: formatTime(w.starts_at, ctx.tz),
      end: formatTime(w.ends_at, ctx.tz),
      state: w.state,
    })),
    [
      { header: 'ID', key: 'id' },
      { header: 'SERVICE', key: 'service' },
      { header: 'TITLE', key: 'title' },
      { header: 'START', key: 'start' },
      { header: 'END', key: 'end' },
      { header: 'STATE', key: 'state' },
    ],
  );
}

function checkIso(flag: string, value: string | undefined, usage: string): number {
  if (value === undefined) throw new UsageError(`missing --${flag}\nusage: ${usage}`);
  const t = Date.parse(value);
  if (!ISO.test(value) || Number.isNaN(t)) {
    throw new UsageError(`--${flag} must be an ISO-8601 date-time with a timezone, e.g. 2026-01-07T02:00:00Z: "${value}"`);
  }
  return t;
}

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

async function list(ctx: Context, client: Client, positionals: string[], json: boolean, state: string | undefined) {
  if (positionals.length > 1) throw new UsageError(`usage: ${USAGES.list}`);
  if (state !== undefined && !STATES.includes(state as MaintenanceState)) {
    throw new UsageError(`invalid --state "${state}"; allowed: ${STATES.join(', ')}`);
  }
  const ref = positionals[0];
  const service = ref === undefined ? undefined : await resolveService(client, ref);
  const windows = await client.listMaintenance({
    ...(service ? { service_id: service.id } : {}),
    ...(state ? { state: state as MaintenanceState } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(windows, null, 2) + '\n');
  } else if (windows.length === 0) {
    ctx.out('no maintenance windows\n');
  } else {
    ctx.out(await renderWindows(ctx, client, windows, service));
  }
  return 0;
}

async function create(
  ctx: Context,
  client: Client,
  positionals: string[],
  json: boolean,
  values: { title?: string; start?: string; end?: string; description?: string },
) {
  if (positionals.length !== 1) throw new UsageError(`usage: ${USAGES.create}`);
  if (values.title === undefined) throw new UsageError(`missing --title\nusage: ${USAGES.create}`);
  const start = checkIso('start', values.start, USAGES.create);
  const end = checkIso('end', values.end, USAGES.create);
  if (end <= start) throw new UsageError('--end must be after --start');
  const service = await resolveService(client, positionals[0] as string);
  const w = await client.createMaintenance(service.id, {
    title: values.title,
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(end).toISOString(),
    ...(values.description !== undefined ? { description: values.description } : {}),
  });
  ctx.out(json ? JSON.stringify(w, null, 2) + '\n' : detail(w, ctx.tz));
  return 0;
}

async function edit(
  ctx: Context,
  client: Client,
  positionals: string[],
  json: boolean,
  values: { title?: string; start?: string; end?: string; description?: string },
) {
  const raw = positionals[0];
  if (positionals.length !== 1 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
    throw new UsageError(`usage: ${USAGES.edit} (id must be a positive integer)`);
  }
  if (values.title === undefined && values.start === undefined && values.end === undefined && values.description === undefined) {
    throw new UsageError(`give at least one of --title, --start, --end, --description\nusage: ${USAGES.edit}`);
  }
  const start = values.start === undefined ? undefined : checkIso('start', values.start, USAGES.edit);
  const end = values.end === undefined ? undefined : checkIso('end', values.end, USAGES.edit);
  if (start !== undefined && end !== undefined && end <= start) throw new UsageError('--end must be after --start');
  const w = await client.editMaintenance(Number(raw), {
    ...(values.title !== undefined ? { title: values.title } : {}),
    ...(start !== undefined ? { starts_at: new Date(start).toISOString() } : {}),
    ...(end !== undefined ? { ends_at: new Date(end).toISOString() } : {}),
    ...(values.description !== undefined ? { description: values.description } : {}),
  });
  ctx.out(json ? JSON.stringify(w, null, 2) + '\n' : detail(w, ctx.tz));
  return 0;
}

async function cancel(ctx: Context, client: Client, positionals: string[], json: boolean, yes: boolean) {
  const raw = positionals[0];
  if (positionals.length !== 1 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
    throw new UsageError(`usage: ${USAGES.cancel} (id must be a positive integer)`);
  }
  if (!yes) {
    if (ctx.stdin.isTTY !== true) {
      throw new UsageError('refusing to cancel without confirmation: pass --yes');
    }
    ctx.err(`Cancel maintenance window ${raw}? [y/N] `);
    if (!(await readConfirmation(ctx))) {
      ctx.err('aborted\n');
      return 1;
    }
  }
  const w = await client.cancelMaintenance(Number(raw));
  ctx.out(json ? JSON.stringify(w, null, 2) + '\n' : `canceled maintenance window ${w.id}: ${w.title}\n`);
  return 0;
}

async function overlaps(ctx: Context, client: Client, positionals: string[], json: boolean, values: { from?: string; to?: string; service?: string }) {
  if (positionals.length > 0) throw new UsageError(`usage: ${USAGES.overlaps}`);
  const from = parseWhen('from', values.from, 'start', USAGES.overlaps);
  const to = parseWhen('to', values.to, 'end', USAGES.overlaps);
  if (to <= from) throw new UsageError('--to must be after --from');
  const service = values.service === undefined ? undefined : await resolveService(client, values.service);
  const windows = await client.listMaintenanceOverlaps({
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    ...(service ? { service_id: service.id } : {}),
  });
  if (json) {
    ctx.out(JSON.stringify(windows, null, 2) + '\n');
  } else {
    ctx.out(await renderWindows(ctx, client, windows, service));
  }
  return 0;
}

export const maintenanceCommand: Command = {
  name: 'maintenance',
  summary: 'List, create, edit and cancel maintenance windows',
  usage: 'tidepool maintenance <list|create|edit|cancel|overlaps>',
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
    const name = sub === 'list' || sub === 'create' || sub === 'edit' || sub === 'cancel' || sub === 'overlaps' ? sub : undefined;
    if (name === undefined) {
      ctx.err(`error: unknown subcommand "${sub ?? ''}"\n${USAGE}`);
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
          state: { type: 'string' },
          title: { type: 'string' },
          start: { type: 'string' },
          end: { type: 'string' },
          description: { type: 'string' },
          from: { type: 'string' },
          to: { type: 'string' },
          service: { type: 'string' },
          yes: { type: 'boolean', short: 'y' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${USAGES[name]}`);
    }
    const { values } = parsed;
    // positionals[0] is "maintenance", [1] the subcommand.
    const rest = parsed.positionals.slice(2);
    const flags = (allowed: string[]) => {
      const extra = ['state', 'title', 'start', 'end', 'description', 'from', 'to', 'service'].filter(
        (k) => !allowed.includes(k) && values[k as 'state'] !== undefined,
      );
      if (extra.length > 0) throw new UsageError(`unknown option --${extra[0]}\nusage: ${USAGES[name]}`);
      if (values.yes !== undefined && name !== 'cancel') throw new UsageError(`unknown option --yes\nusage: ${USAGES[name]}`);
    };
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const json = values.json === true;
    return apiErrors(ctx, () => {
      if (name === 'list') {
        flags(['state']);
        return list(ctx, client, rest, json, values.state);
      }
      if (name === 'create') {
        flags(['title', 'start', 'end', 'description']);
        return create(ctx, client, rest, json, values);
      }
      if (name === 'edit') {
        flags(['title', 'start', 'end', 'description']);
        return edit(ctx, client, rest, json, values);
      }
      if (name === 'overlaps') {
        flags(['from', 'to', 'service']);
        return overlaps(ctx, client, rest, json, values);
      }
      flags([]);
      return cancel(ctx, client, rest, json, values.yes === true);
    });
  },
};
