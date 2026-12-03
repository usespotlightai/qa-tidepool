import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime } from '../format.js';
import { resolveService } from '../resolve.js';

const USAGE = 'tidepool oncall <name|id> [--json]';

export const oncallCommand: Command = {
  name: 'oncall',
  summary: 'Show who is on call for a service',
  usage: USAGE,
  async run(ctx) {
    const ref = ctx.args.filter((a) => a !== '--json');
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
