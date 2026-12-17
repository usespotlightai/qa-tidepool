import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents tag <id> (<tag...> | --clear | [--add <tag>]... [--remove <tag>]...) [--json]';

export const incidentsTag: Subcommand = {
  name: 'tag',
  summary: "Replace, clear, or add and remove an incident's tags",
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          clear: { type: 'boolean' },
          add: { type: 'string', multiple: true },
          remove: { type: 'string', multiple: true },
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
    const add = values.add ?? [];
    const remove = values.remove ?? [];
    const delta = add.length + remove.length > 0;
    if (Number(clear) + Number(tags.length > 0) + Number(delta) !== 1) throw new UsageError(`usage: ${usage}`);
    if ([...add, ...remove].some((t) => t.trim() === '')) throw new UsageError(`usage: ${usage}`);
    const addTags = add.map((t) => t.trim());
    const removeTags = remove.map((t) => t.trim());
    if (addTags.some((t) => removeTags.includes(t))) throw new UsageError(`usage: ${usage}`);

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident;
    try {
      incident = delta
        ? await client.patchIncidentTags(id, {
            ...(addTags.length > 0 && { add: addTags }),
            ...(removeTags.length > 0 && { remove: removeTags }),
          })
        : await client.setIncidentTags(id, tags);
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
