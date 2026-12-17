import { incidentsCommand } from './commands/incidents.js';
import { oncallCommand } from './commands/oncall.js';
import { sloCommand } from './commands/slo.js';
import { statusCommand } from './commands/status.js';
import { maintenanceCommand } from './commands/maintenance.js';
import { webhooksCommand } from './commands/webhooks.js';
import { channelsCommand } from './commands/channels.js';
import { servicesCommand } from './commands/services.js';
import { exportCommand } from './commands/export.js';
import { reportCommand } from './commands/report.js';
import { postmortemCommand } from './commands/postmortem.js';
import { timelineCommand } from './commands/timeline.js';
import { actionItemsCommand } from './commands/action-items.js';
import { importCommand } from './commands/import.js';
import { tagsCommand } from './commands/tags.js';
import { completionCommand } from './commands/completion.js';

export type IO = {
  fetch: typeof fetch;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Clock in epoch milliseconds; injectable so output stays deterministic in tests. */
  now: () => number;
  /** Standard input, shaped like `process.stdin`; injectable so tests never touch the real one. */
  /** Writes a file, replacing it; injectable so tests never touch the real disk. */
  writeFile: (path: string, data: string) => Promise<void>;
  stdin: { isTTY?: boolean } & AsyncIterable<string | Uint8Array>;
  /** Reads a file as UTF-8 text; injectable so tests never touch disk. */
  readFile?: (path: string) => Promise<string>;
  /** Waits for the given milliseconds; injectable so tests stay fast. */
  sleep?: (ms: number) => Promise<void>;
};

export type Context = IO & {
  /** API base URL, without trailing slashes. */
  baseUrl: string;
  /** Environment variables; injected so tests never read the real one. */
  env: Record<string, string | undefined>;
  /** Positional arguments after the command name. */
  args: string[];
  /** The raw arguments as given, for commands that parse their own options. */
  argv: string[];
  /** IANA zone (or `UTC`) that timestamps are printed in. */
  tz: string;
  /** Every registered command, for commands that list their siblings (such as `completion`). */
  commands: Command[];
};

export type Command = {
  name: string;
  summary: string;
  usage: string;
  /** Literal subcommand names (no `<id>`-style placeholders), for shell completion. */
  subcommands?: string[];
  /** `false` lets the command run without an API URL; `baseUrl` is then `''`. */
  needsApi?: false;
  run(ctx: Context): Promise<number>;
};

/** Commands the dispatcher knows about. Later tasks register theirs here. */
export const commands: Command[] = [incidentsCommand, oncallCommand, sloCommand, postmortemCommand, maintenanceCommand, statusCommand, webhooksCommand, channelsCommand, exportCommand, reportCommand, timelineCommand, importCommand, servicesCommand, actionItemsCommand, tagsCommand, completionCommand];
