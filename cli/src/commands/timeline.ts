import { formatTime } from '../format.js';
import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { TIMELINE_KINDS, type TimelineKind } from '../types.js';

const USAGE_LINE = 'tidepool timeline <id> [--kind <kind>] [--since <duration>] [--limit <n>] [--json]';
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Parses `30m`, `2h`, `1d` or `1w` into milliseconds. */
/** Parses a positive integer option value, else a usage error that ends with `usageText`. */
export function parsePositiveInt(name: string, v: string, usageText: string): number {
  if (!/^\d+$/.test(v) || Number(v) < 1) {
    throw new UsageError(`${name} must be a positive integer: "${v}"\n${usageText}`);
  }
  return Number(v);
}

export function parseSince(value: string): number {
  if (!/^[1-9]\d*[mhdw]$/.test(value)) {
    throw new UsageError(
      `--since must be a positive integer followed by m, h, d or w (e.g. 30m, 2h, 1d, 1w): "${value}"\nusage: ${USAGE_LINE}`,
    );
  }
  return Number(value.slice(0, -1)) * UNIT_MS[value.slice(-1)]!;
}

export const timelineCommand: Command = {
  name: 'timeline',
  summary: "Print an incident's timeline, oldest first",
  usage: USAGE_LINE,
  async run(ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          kind: { type: 'string' },
          since: { type: 'string' },
          limit: { type: 'string' },
          url: { type: 'string' },
          tz: { type: 'string' },
          json: { type: 'boolean' },
          help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${USAGE_LINE}`);
    }
    const { values, positionals } = parsed;
    // positionals[0] is the command name itself.
    const raw = positionals[1];
    if (positionals.length !== 2 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
      throw new UsageError(`usage: ${USAGE_LINE}`);
    }
    const id = Number(raw);
    const kind = values.kind;
    if (kind !== undefined && !(TIMELINE_KINDS as readonly string[]).includes(kind)) {
      throw new UsageError(`invalid --kind "${kind}"; allowed: ${TIMELINE_KINDS.join(', ')}\nusage: ${USAGE_LINE}`);
    }
    const sinceMs = values.since === undefined ? undefined : parseSince(values.since);

    const limit = values.limit === undefined ? undefined : parsePositiveInt('--limit', values.limit, `usage: ${USAGE_LINE}`);

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let entries;
    try {
      entries = await client.listTimeline(id, { kind: kind as TimelineKind | undefined });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: ${e.message}\n`);
        return 1;
      }
      throw e;
    }

    if (sinceMs !== undefined) {
      const cutoff = ctx.now() - sinceMs;
      entries = entries.filter((e) => Date.parse(e.created_at) >= cutoff);
    }

    if (limit !== undefined) {
      const total = entries.length;
      entries = entries.slice(0, limit);
      if (entries.length < total) {
        ctx.err(`showing first ${limit} of ${total} entries\n`);
      }
    }

    if (values.json === true) {
      ctx.out(JSON.stringify(entries, null, 2) + '\n');
      return 0;
    }

    if (entries.length === 0) return 0;

    const lines = entries.map((e) => {
      const t = Date.parse(e.created_at);
      const when = Number.isNaN(t) ? e.created_at : ctx.tz === 'UTC' ? new Date(t).toISOString() : formatTime(e.created_at, ctx.tz);
      const [first = '', ...rest] = e.body.replace(/\r\n/g, '\n').split('\n');
      const author = e.author === null ? '' : ` (${e.author})`;
      return [`${when}  ${e.kind}  ${first}`, ...rest.map((l) => `    ${l}`)].join('\n') + author;
    });
    ctx.out(lines.join('\n') + '\n');
    return 0;
  },
};
