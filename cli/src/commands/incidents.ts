import { parseArgs } from 'node:util';
import type { Command, Context } from '../commands.js';
import { incidentSubcommands } from './incidents-subcommands.js';

export interface Subcommand {
  name: string;
  summary: string;
  usage: string;
  /** `rest` is the raw argv with `incidents` and the subcommand name removed. */
  run(ctx: Context, rest: string[]): Promise<number>;
}

export function incidentsUsage(subcommands: Subcommand[]): string {
  const width = Math.max(0, ...subcommands.map((s) => s.name.length));
  return [
    'Usage: tidepool incidents <subcommand> [options]',
    '',
    'Subcommands:',
    ...subcommands.map((s) => `  ${s.name.padEnd(width)}  ${s.summary}`),
    '',
    ...subcommands.map((s) => s.usage),
    '',
  ].join('\n');
}

/** Removes the first occurrence of `token` at or after `from`. */
function removeAt(argv: string[], token: string, from: number): { rest: string[]; index: number } {
  const index = argv.indexOf(token, from);
  return { rest: [...argv.slice(0, index), ...argv.slice(index + 1)], index };
}

export function makeIncidentsCommand(subcommands: Subcommand[]): Command {
  return {
    name: 'incidents',
    summary: 'List and work incidents',
    usage: 'tidepool incidents <subcommand>',
    subcommands: subcommands.map((s) => s.name),
    async run(ctx) {
      // main parses leniently, so take the subcommand from our own parse of argv.
      const { positionals } = parseArgs({
        args: ctx.argv,
        options: { url: { type: 'string' }, tz: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
        allowPositionals: true,
        strict: false,
      });
      const name = positionals[1];
      if (name === undefined) {
        ctx.out(incidentsUsage(subcommands));
        return 0;
      }
      const sub = subcommands.find((s) => s.name === name);
      if (!sub) {
        ctx.err(`error: unknown subcommand "${name}"\n${incidentsUsage(subcommands)}`);
        return 2;
      }
      const first = removeAt(ctx.argv, 'incidents', 0);
      const { rest } = removeAt(first.rest, name, first.index);
      return sub.run(ctx, rest);
    },
  };
}

export const incidentsCommand = makeIncidentsCommand(incidentSubcommands);

