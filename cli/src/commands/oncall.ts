import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { resolveService } from '../resolve.js';

const USAGE = 'tidepool oncall <name|id> [--json] | tidepool oncall next <team> [--json] | tidepool oncall --all [--json]';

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
  summary: 'Show who is on call for a service, or for every team with --all',
  usage: USAGE,
  async run(ctx) {
    const ref = ctx.args.filter((a) => a !== '--json');
    if (ctx.argv.includes('--all')) {
      if (ref.length > 0) throw new UsageError(`usage: ${USAGE}`);
      return runAll(ctx);
    }
    if (ref[0] === 'next') return runNext(ctx, ref.slice(1));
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
