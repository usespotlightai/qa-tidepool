import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';

const SET_USAGE = 'tidepool oncall set <team> --people <name,name,...> --start YYYY-MM-DD [--json] (replaces any existing rotation)';
const USAGE = `tidepool oncall <name|id> [--json] | tidepool oncall next <team> [--json] | tidepool oncall --all [--json] | ${SET_USAGE}`;

// The API anchors weeks at UTC midnight, so a week's date is the instant `<date>T00:00:00Z`.
const weekInstant = (date: string) => `${date}T00:00:00Z`;

async function runNext(ctx: Parameters<Command['run']>[0], rest: string[]): Promise<number> {
  const team = rest[0];
  if (rest.length !== 1 || team === undefined) throw new UsageError(`usage: ${USAGE}`);
  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  let next;
  try {
    next = await client.getTeamNextOnCall(team);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      ctx.err(`error: ${team}: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
  if (ctx.argv.includes('--json')) {
    ctx.out(JSON.stringify(next, null, 2) + '\n');
    return 0;
  }
  ctx.out(
    `Team     ${next.team}\n` +
      `Next     ${next.person}\n` +
      `Shift    ${formatTime(weekInstant(next.week_start), ctx.tz)} -> ${formatTime(weekInstant(next.week_end), ctx.tz)}\n`,
  );
  return 0;
}

/** A real calendar date in YYYY-MM-DD form, as the API requires for `rotation_start`. */
function parseStart(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const t = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isNaN(t) && new Date(t).toISOString().startsWith(value)) return value;
  }
  throw new UsageError(`--start must be a valid date (YYYY-MM-DD): "${value}"`);
}

/** Splits the comma list into trimmed names; an empty entry or a case-insensitive duplicate (as the API compares) is a usage error. */
function parsePeople(value: string): string[] {
  const people = value.split(',').map((p) => p.trim());
  if (people.some((p) => p === '')) throw new UsageError(`--people has an empty name: "${value}"\nusage: ${SET_USAGE}`);
  const seen = new Set<string>();
  for (const p of people) {
    if (seen.has(p.toLowerCase())) throw new UsageError(`duplicate person: ${p}`);
    seen.add(p.toLowerCase());
  }
  return people;
}

async function runSet(ctx: Parameters<Command['run']>[0]): Promise<number> {
  // main parses leniently (an option value would leak into ctx.args), so use our own strict parse.
  let parsed;
  try {
    parsed = parseArgs({
      args: ctx.argv,
      options: {
        people: { type: 'string' },
        start: { type: 'string' },
        json: { type: 'boolean' },
        url: { type: 'string' },
        tz: { type: 'string' },
        timeout: { type: 'string' },
        deadline: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (e) {
    throw new UsageError(`${e instanceof Error ? e.message : String(e)}\nusage: ${SET_USAGE}`);
  }
  const { values } = parsed;
  // positionals[0] is "oncall", [1] "set".
  const rest = parsed.positionals.slice(2);
  const team = rest[0];
  if (rest.length !== 1 || team === undefined) throw new UsageError(`usage: ${SET_USAGE}`);
  if (values.people === undefined) throw new UsageError(`missing --people\nusage: ${SET_USAGE}`);
  if (values.start === undefined) throw new UsageError(`missing --start\nusage: ${SET_USAGE}`);
  const people = parsePeople(values.people);
  const rotationStart = parseStart(values.start);

  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  let saved;
  try {
    saved = await client.setOnCallRotation(team, { people, rotation_start: rotationStart });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      ctx.err(`error: team ${team} not found\n`);
      return 1;
    }
    if (e instanceof ApiError && e.status === 400) {
      ctx.err(`error: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
  if (values.json === true) {
    ctx.out(JSON.stringify(saved, null, 2) + '\n');
    return 0;
  }
  ctx.out(`Team     ${saved.team}\n` + `People   ${saved.people.join(', ')}\n` + `Start    ${saved.rotation_start}\n`);
  return 0;
}

async function runAll(ctx: Parameters<Command['run']>[0]): Promise<number> {
  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  const list = await client.getAllOnCall();
  if (ctx.argv.includes('--json')) {
    ctx.out(JSON.stringify(list, null, 2) + '\n');
    return 0;
  }
  if (list.length === 0) {
    ctx.out('No on-call rotations.\n');
    return 0;
  }
  ctx.out(
    table(
      list.map((t) => ({ team: t.team, person: t.person, end: formatTime(weekInstant(t.week_end), ctx.tz) })),
      [
        { header: 'TEAM', key: 'team' },
        { header: 'ON CALL', key: 'person' },
        { header: 'SHIFT END', key: 'end' },
      ],
    ),
  );
  return 0;
}

export const oncallCommand: Command = {
  name: 'oncall',
  summary: "Show who is on call for a service, or for every team with --all; set a team's rotation with set",
  usage: USAGE,
  // Keep in step with the dispatch in run; `<name|id>` is not completed.
  subcommands: ['next', 'set'],
  async run(ctx) {
    const ref = ctx.args.filter((a) => a !== '--json');
    if (ctx.argv.includes('--all')) {
      if (ref.length > 0) throw new UsageError(`usage: ${USAGE}`);
      return runAll(ctx);
    }
    if (ref[0] === 'next') return runNext(ctx, ref.slice(1));
    if (ref[0] === 'set') return runSet(ctx);
    if (ref.length !== 1 || ref[0] === undefined) throw new UsageError(`usage: ${USAGE}`);
    const json = ctx.argv.includes('--json');

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const svc = await resolveService(client, ref[0]);
    let onCall;
    try {
      onCall = await client.getServiceOnCall(svc.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: ${svc.name}: ${e.message}\n`);
        return 1;
      }
      throw e;
    }

    if (json) {
      ctx.out(JSON.stringify(onCall, null, 2) + '\n');
      return 0;
    }
    ctx.out(
      `Service  ${svc.name} (#${svc.id})\n` +
        `On call  ${onCall.person.name} ${onCall.person.email}\n` +
        `Shift    ${formatTime(onCall.shift_start, ctx.tz)} -> ${formatTime(onCall.shift_end, ctx.tz)}\n`,
    );
    return 0;
  },
};
