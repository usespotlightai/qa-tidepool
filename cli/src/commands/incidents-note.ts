import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime } from '../format.js';
import type { Context } from '../commands.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents note <id> <text...|-> [--author <name>] [--json]';

async function readStdin(stdin: Context['stdin']): Promise<string> {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('').replace(/[\r\n]+$/, '');
}

export const incidentsNote: Subcommand = {
  name: 'note',
  summary: 'Add a note to an incident timeline',
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          tz: { type: 'string' },
          author: { type: 'string' },
          json: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch {
      throw new UsageError(`usage: ${usage}`);
    }
    const { values, positionals } = parsed;

    const rawId = positionals[0];
    if (rawId === undefined) throw new UsageError(`usage: ${usage}`);
    if (!/^[1-9]\d*$/.test(rawId)) throw new UsageError(`usage: ${usage}`);
    const id = Number(rawId);

    const words = positionals.slice(1);
    let text = words.join(' ');
    if (words.length === 0 || text === '-') {
      if (ctx.stdin.isTTY === true) throw new UsageError(`usage: ${usage}`);
      text = await readStdin(ctx.stdin);
    }
    const body = text.trim();
    if (body === '') throw new UsageError(`usage: ${usage}`);

    const author = values.author?.trim() || ctx.env.TIDEPOOL_AUTHOR?.trim() || undefined;
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let entry;
    try {
      entry = await client.addNote(id, author ? { body, author } : { body });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: incident ${id} not found\n`);
        return 1;
      }
      throw e;
    }

    if (values.json === true) {
      ctx.out(JSON.stringify(entry, null, 2) + '\n');
      return 0;
    }
    ctx.out(`added note to #${id}\ntime ${formatTime(entry.created_at, ctx.tz)}\n`);
    return 0;
  },
};
