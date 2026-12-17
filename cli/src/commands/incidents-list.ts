import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { parseOptionalWhen } from '../dates.js';
import { UsageError } from '../errors.js';
import { formatAge, table } from '../format.js';
import { resolveService } from '../resolve.js';
import type { Incident, IncidentStatus, Severity } from '../types.js';
import type { Subcommand } from './incidents.js';
import { parsePositiveInt, parseSince } from './timeline.js';

const STATUSES = ['triggered', 'acknowledged', 'resolved', 'open', 'all'] as const;
// Mirrors the API's TITLE_LIMIT for the `q` filter.
const SEARCH_LIMIT = 200;
export const SEVERITIES: Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

type StatusFilter = (typeof STATUSES)[number];

function isStatus(v: string): v is StatusFilter {
  return (STATUSES as readonly string[]).includes(v);
}
function isSeverity(v: string): v is Severity {
  return (SEVERITIES as string[]).includes(v);
}

function severityRank(s: string): number {
  const i = SEVERITIES.indexOf(s as Severity);
  return i === -1 ? SEVERITIES.length : i;
}

function time(s: string): number {
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function compare(a: Incident, b: Incident): number {
  return severityRank(a.severity) - severityRank(b.severity) || time(b.created_at) - time(a.created_at) || b.id - a.id;
}

const usage = 'tidepool incidents list [--service <name|id>] [--status <triggered|acknowledged|resolved|open|all>] [--severity SEV1..SEV4]... [--owner <email>] [--responder <name> | --unassigned] [--tag <tag>]... [--search <text>] [--since <date|duration e.g. 7d>] [--until <date|duration e.g. 7d>] [--limit <n>] [--json]';

export const incidentsList: Subcommand = {
  name: 'list',
  summary: 'List incidents (default: open)',
  usage,
  async run(ctx, rest) {
    let values;
    try {
      ({ values } = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          tz: { type: 'string' },
          service: { type: 'string' },
          status: { type: 'string' },
          severity: { type: 'string', multiple: true },
          owner: { type: 'string' },
          responder: { type: 'string' },
          assignee: { type: 'string' },
          unassigned: { type: 'boolean' },
          tag: { type: 'string', multiple: true },
          search: { type: 'string', multiple: true },
          since: { type: 'string' },
          until: { type: 'string' },
          limit: { type: 'string' },
          json: { type: 'boolean' },
        },
        allowPositionals: false,
      }));
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\n${usage}`);
    }

    const status = values.status ?? 'open';
    if (!isStatus(status)) {
      throw new UsageError(`invalid --status "${status}"; allowed: ${STATUSES.join(', ')}`);
    }
    const severities: Severity[] = [];
    for (const s of values.severity ?? []) {
      if (!isSeverity(s)) throw new UsageError(`invalid --severity "${s}"; allowed: ${SEVERITIES.join(', ')}`);
      if (!severities.includes(s)) severities.push(s);
    }
    const severity = severities.length > 0 ? severities : undefined;

    let owner = values.owner?.trim();
    if (owner === '') throw new UsageError(`--owner must not be blank\n${usage}`);

    let responder = values.responder?.trim();
    const assignee = values.assignee?.trim();
    if (assignee !== undefined) {
      if (assignee === '') throw new UsageError(`--assignee must not be blank\n${usage}`);
      if (responder !== undefined && responder.toLowerCase() !== assignee.toLowerCase()) {
        throw new UsageError(`--responder and --assignee must match\n${usage}`);
      }
      if (responder === undefined) ctx.err('warning: --assignee is deprecated; use --responder\n');
      responder ??= assignee;
    }
    if (responder === '') throw new UsageError(`--responder must not be blank\n${usage}`);
    if (responder !== undefined && values.unassigned === true) {
      throw new UsageError(`--responder and --unassigned cannot be combined\n${usage}`);
    }

    const tag = values.tag?.map((t) => t.trim());
    if (tag?.some((t) => t === '')) throw new UsageError(`--tag must not be blank\n${usage}`);

    if ((values.search?.length ?? 0) > 1) throw new UsageError(`--search may be given only once\n${usage}`);
    const q = values.search?.[0]?.trim();
    if (q === '') throw new UsageError(`--search must not be empty\n${usage}`);
    if (q !== undefined && q.length > SEARCH_LIMIT) throw new UsageError(`--search must be at most ${SEARCH_LIMIT} characters\n${usage}`);

    // Helper to parse a time bound: a duration (30m, 2h, 7d, 1w) relative to now, or a date/ISO-8601 with offset.
    const resolveBound = (flag: string, value: string | undefined, edge: 'start' | 'end'): number | undefined => {
      if (value === undefined) return undefined;
      if (/^[1-9]\d*[mhdw]$/.test(value)) {
        try {
          return ctx.now() - parseSince(value);
        } catch (e) {
          if (e instanceof UsageError && e.message.includes('--since')) {
            throw new UsageError(e.message.replace('--since', `--${flag}`));
          }
          throw e;
        }
      }
      return parseOptionalWhen(flag, value, edge);
    };

    // A duration (30m, 2h, 7d, 1w) is relative to now; anything else is a date or an ISO-8601 time with an offset.
    const createdAfterMs = resolveBound('since', values.since, 'start');
    const createdBeforeMs = resolveBound('until', values.until, 'end');

    if (createdAfterMs !== undefined && createdBeforeMs !== undefined && createdBeforeMs < createdAfterMs) {
      throw new UsageError(`--until must not be earlier than --since\n${usage}`);
    }

    let createdAfter: string | undefined;
    if (createdAfterMs !== undefined) {
      createdAfter = new Date(createdAfterMs).toISOString();
    }

    let createdBefore: string | undefined;
    if (createdBeforeMs !== undefined) {
      createdBefore = new Date(createdBeforeMs).toISOString();
    }

    const limit = values.limit === undefined ? undefined : parsePositiveInt('--limit', values.limit, usage);

    const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch, retry429: { sleep, max: 3 } });
    const service_id = values.service === undefined ? undefined : (await resolveService(client, values.service)).id;
    const base = { service_id, severity, owner, responder, unassigned: values.unassigned === true ? true : undefined, tag, q, created_after: createdAfter, created_before: createdBefore, max: limit === undefined ? undefined : limit + 1 };

    let incidents: Incident[];
    if (status === 'open') {
      const [triggered, acknowledged] = await Promise.all(
        (['triggered', 'acknowledged'] as IncidentStatus[]).map((s) => client.listIncidents({ ...base, status: s })),
      );
      const seen = new Set<number>();
      incidents = [...(triggered ?? []), ...(acknowledged ?? [])].filter((i) => !seen.has(i.id) && seen.add(i.id));
    } else {
      incidents = await client.listIncidents({ ...base, status: status === 'all' ? '' : status });
    }
    // The API lists newest first, so early stopping yields the newest `limit` (fetched one extra to see if more exist).
    let truncated = false;
    if (limit !== undefined) {
      incidents.sort((a, b) => time(b.created_at) - time(a.created_at) || b.id - a.id);
      truncated = incidents.length > limit;
      incidents = incidents.slice(0, limit);
    }
    incidents.sort(compare);
    const notice = () => {
      if (truncated) ctx.err(`showing newest ${limit} incidents; more match\n`);
    };

    if (values.json === true) {
      ctx.out(JSON.stringify(incidents, null, 2) + '\n');
      notice();
      return 0;
    }
    if (incidents.length === 0) {
      ctx.out('no incidents\n');
      return 0;
    }

    const names = new Map((await client.listServices()).map((s) => [s.id, s.name]));
    const rows = incidents.map((i) => ({
      id: String(i.id),
      sev: i.severity,
      status: i.status,
      service: names.get(i.service_id) ?? `#${i.service_id}`,
      responder: i.responder ?? '-',
      created: formatAge(i.created_at, ctx.now()),
      title: i.title,
    }));
    ctx.out(
      table(rows, [
        { header: 'ID', key: 'id' },
        { header: 'SEV', key: 'sev' },
        { header: 'STATUS', key: 'status' },
        { header: 'SERVICE', key: 'service' },
        { header: 'RESPONDER', key: 'responder' },
        { header: 'AGE/CREATED', key: 'created' },
        { header: 'TITLE', key: 'title' },
      ]),
    );
    notice();
    return 0;
  },
};
