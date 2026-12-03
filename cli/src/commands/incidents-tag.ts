import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents tag <id> <tag...> [--clear] [--json]';

export const incidentsTag: Subcommand = {
  name: 'tag',
  summary: "Replace an incident's tags",
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          clear: { type: 'boolean' },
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

    const tags = positionals.slice(1);
    const clear = values.clear === true;
    if (clear === (tags.length > 0)) throw new UsageError(`usage: ${usage}`);

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident;
    try {
      incident = await client.setIncidentTags(id, tags);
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
    ctx.out(`#${id} tags: ${incident.tags.length === 0 ? '(none)' : incident.tags.join(', ')}\n`);
    return 0;
  },
};
