import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Subcommand } from './incidents.js';

interface TransitionSpec {
  name: 'ack' | 'resolve';
  /** Past tense shown in the confirmation line. */
  past: string;
  summary: string;
}

/** Builds `incidents ack` / `incidents resolve`: POST the transition and print the result. The API owns the rules. */
export function makeTransition({ name, past, summary }: TransitionSpec): Subcommand {
  const usage = `tidepool incidents ${name} <id> [--json]`;
  return {
    name,
    summary,
    usage,
    async run(ctx, rest) {
      let values;
      let positionals;
      try {
        ({ values, positionals } = parseArgs({
          args: rest,
          options: { url: { type: 'string' }, json: { type: 'boolean' } },
          allowPositionals: true,
        }));
      } catch (e) {
        throw new UsageError(`${e instanceof Error ? e.message : String(e)}\n${usage}`);
      }
      const raw = positionals[0];
      if (positionals.length !== 1 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
        throw new UsageError(`${name} requires a numeric incident id\n${usage}`);
      }
      const id = Number(raw);

      const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
      try {
        const incident = await (name === 'ack' ? client.acknowledgeIncident(id) : client.resolveIncident(id));
        ctx.out(values.json === true ? JSON.stringify(incident, null, 2) + '\n' : `#${incident.id} ${past} — ${incident.title}\n`);
        return 0;
      } catch (e) {
        // Status 0 is a network failure; leave that to the shared handler.
        if (e instanceof ApiError && e.status > 0) {
          ctx.err(`error: ${e.message}\n`);
          return 1;
        }
        throw e;
      }
    },
  };
}
