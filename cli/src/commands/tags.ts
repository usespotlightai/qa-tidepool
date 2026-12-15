import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { UsageError } from '../errors.js';
import { table } from '../format.js';

const USAGE = 'tidepool tags [--json]';

export const tagsCommand: Command = {
  name: 'tags',
  summary: 'List tags in use with incident counts',
  usage: USAGE,
  async run(ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          json: { type: 'boolean' },
          url: { type: 'string' },
          tz: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : 'invalid arguments'}\nusage: ${USAGE}`);
    }
    // positionals[0] is "tags".
    if (parsed.positionals.length !== 1) throw new UsageError(`usage: ${USAGE}`);
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    // Code-unit order, like the API's SQLite BINARY ordering; keeps the output sorted whatever the API does.
    const tags = [...(await client.listTags())].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    if (parsed.values.json === true) ctx.out(JSON.stringify(tags, null, 2) + '\n');
    else if (tags.length === 0) ctx.out('no tags\n');
    else
      ctx.out(
        table(
          tags.map((t) => ({ tag: t.tag, count: String(t.count) })),
          [
            { header: 'TAG', key: 'tag' },
            { header: 'COUNT', key: 'count' },
          ],
        ),
      );
    return 0;
  },
};
