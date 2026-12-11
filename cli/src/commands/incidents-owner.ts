import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents owner <id> (--name <name> --email <email> | --clear) [--json]';

export const incidentsOwner: Subcommand = {
  name: 'owner',
  summary: "Set an incident's owner",
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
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

    const clear = values.clear === true;
    const rawName = values.name;
    const rawEmail = values.email;
    const name = rawName ? rawName.trim() : undefined;
    const email = rawEmail ? rawEmail.trim() : undefined;

    // Either --clear alone, or both --name and --email with no --clear
    const hasNameEmail = rawName !== undefined || rawEmail !== undefined;
    if (clear === hasNameEmail) throw new UsageError(`usage: ${usage}`);

    if (name === '' || email === '') throw new UsageError(`usage: ${usage}`);

    if (!clear && (!name || !email)) throw new UsageError(`usage: ${usage}`);

    const owner = clear ? null : { name: name!, email: email! };

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident;
    try {
      incident = await client.setIncidentOwner(id, owner);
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

    const ownerStr =
      incident.owner_name && incident.owner_email ? `${incident.owner_name} <${incident.owner_email}>` : '(none)';
    ctx.out(`#${id} owner: ${ownerStr}\n`);
    return 0;
  },
};
