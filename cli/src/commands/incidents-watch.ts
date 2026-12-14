import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents watch <id> <email...> [--remove] [--json]';

export const incidentsWatch: Subcommand = {
  name: 'watch',
  summary: "Add or remove an incident's watchers",
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          remove: { type: 'boolean' },
          json: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch {
      throw new UsageError(`usage: ${usage}`);
    }
    const { values, positionals } = parsed;

    const rawId = positionals[0];
    if (rawId === undefined || !/^[1-9]\d*$/.test(rawId)) throw new UsageError(`usage: ${usage}`);
    const id = Number(rawId);

    const emails = positionals.slice(1).map((e) => e.trim());
    if (emails.length === 0) throw new UsageError(`usage: ${usage}`);
    const given = new Set(emails.map((e) => e.toLowerCase()));

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident;
    try {
      incident = await client.getIncident(id);
      const current = incident.watchers ?? [];
      const have = new Set(current.map((w) => w.toLowerCase()));
      let next: string[];
      if (values.remove === true) {
        next = current.filter((w) => !given.has(w.toLowerCase()));
      } else {
        next = [...current];
        for (const e of emails) {
          if (!have.has(e.toLowerCase())) {
            have.add(e.toLowerCase());
            next.push(e);
          }
        }
      }
      if (next.length !== current.length) incident = await client.setIncidentWatchers(id, next);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: incident ${id} not found\n`);
        return 1;
      }
      throw e;
    }

    if (values.json === true) {
      ctx.out(JSON.stringify(incident, null, 2) + '\n');
      return 0;
    }
    const list = incident.watchers ?? [];
    ctx.out(`#${id} watchers: ${list.length === 0 ? '(none)' : list.join(', ')}\n`);
    return 0;
  },
};
