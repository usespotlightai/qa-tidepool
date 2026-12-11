import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Incident } from '../types.js';
import type { Subcommand } from './incidents.js';

interface TransitionSpec {
  name: 'ack' | 'resolve' | 'reopen';
  /** Past tense shown in the confirmation line. */
  past: string;
  summary: string;
}

/** Builds `incidents ack` / `incidents resolve` / `incidents reopen`: POST the transition and print the result. The API owns the rules. */
export function makeTransition({ name, past, summary }: TransitionSpec): Subcommand {
  const acceptsNote = name === 'ack' || name === 'reopen';
  const usage = `tidepool incidents ${name} <id> ${acceptsNote ? '[--note <text>] ' : ''}[--json]`;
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
          options: { url: { type: 'string' }, tz: { type: 'string' }, note: { type: 'string' }, json: { type: 'boolean' } },
          allowPositionals: true,
        }));
      } catch (e) {
        throw new UsageError(`usage: ${usage}`);
      }
      const raw = positionals[0];
      if (positionals.length !== 1 || raw === undefined || !/^[1-9]\d*$/.test(raw)) {
        throw new UsageError(`usage: ${usage}`);
      }
      const id = Number(raw);
      let note: string | undefined;
      if (values.note !== undefined) {
        note = values.note.trim();
        if (!acceptsNote || note === '') throw new UsageError(`usage: ${usage}`);
      }

      const actor = name === 'reopen' ? undefined : ctx.env.TIDEPOOL_USER?.trim() || undefined;

      const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
      try {
        let incident: Incident;
        if (name === 'ack') {
          incident = await client.acknowledgeIncident(id, { note, actor });
        } else if (name === 'reopen') {
          incident = await client.reopenIncident(id, note === undefined ? undefined : { note });
        } else {
          incident = await client.resolveIncident(id, { actor });
        }
        ctx.out(values.json === true ? JSON.stringify(incident, null, 2) + '\n' : `#${incident.id} ${past} — ${incident.title}\n`);
        return 0;
      } catch (e) {
        // Status 0 is a network failure; leave that to the shared handler.
        if (e instanceof ApiError && e.status > 0) {
          ctx.err(`error: ${e.status === 404 ? `incident ${id} not found` : e.message}\n`);
          return 1;
        }
        throw e;
      }
    },
  };
}
