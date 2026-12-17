import { readFileSync } from 'node:fs';
import { readFile as readFileAsync, writeFile as fsWriteFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ApiError, TimeoutError, UsageError } from './errors.js';
import { formatDuration, parseDuration } from './duration.js';
import { isValidTimeZone } from './format.js';
import { commands as defaultCommands, type Command, type IO } from './commands.js';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

type MainIO = Partial<IO> & { commands?: Command[] };

function version(): string {
  const url = new URL('../package.json', import.meta.url);
  const pkg: { version: string } = JSON.parse(readFileSync(url, 'utf8'));
  return pkg.version;
}

export function helpText(commands: Command[]): string {
  const lines = [
    'Usage: tidepool [--url <base>] <command> [args]',
    '',
    'Commands:',
  ];
  if (commands.length === 0) lines.push('  (none)');
  const width = Math.max(0, ...commands.map((c) => c.name.length));
  for (const c of commands) lines.push(`  ${c.name.padEnd(width)}  ${c.summary}`);
  lines.push(
    '',
    'Options:',
    '  --url <base>   API base URL (default: $TIDEPOOL_URL)',
    '  --tz <zone>    Show times in an IANA zone (default: $TIDEPOOL_TZ, else UTC)',
    '  --timeout <dur>  Per-request API timeout (default: $TIDEPOOL_TIMEOUT, else 30s; 0 disables)',
    '  -h, --help     Show help',
    '  --version      Show version',
    '',
    'Exit codes: 0 ok, 1 runtime or API error, 2 usage error',
    '',
  );
  return lines.join('\n');
}

export function handleError(e: unknown, err: (s: string) => void): number {
  if (e instanceof UsageError) {
    err(`error: ${e.message}\n`);
    return EXIT_USAGE;
  }
  if (e instanceof ApiError) {
    const suffix = e.status > 0 && !e.message.includes(String(e.status)) ? ` (HTTP ${e.status})` : '';
    err(`error: ${e.message}${suffix}\n`);
    return EXIT_ERROR;
  }
  err(`error: ${e instanceof Error ? e.message : String(e)}\n`);
  return EXIT_ERROR;
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined>,
  io: MainIO = {},
): Promise<number> {
  const out = io.out ?? ((s: string) => process.stdout.write(s));
  const err = io.err ?? ((s: string) => process.stderr.write(s));
  const doFetch = io.fetch ?? fetch;
  const now = io.now ?? Date.now;
  const stdin = io.stdin ?? process.stdin;
  const writeFile = io.writeFile ?? ((path: string, data: string) => fsWriteFile(path, data, 'utf8'));
  const readFile = io.readFile ?? ((path: string) => readFileAsync(path, 'utf8'));
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const commands = io.commands ?? defaultCommands;

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        url: { type: 'string' },
        tz: { type: 'string' },
        timeout: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
      allowPositionals: true,
      strict: false,
    });
  } catch (e) {
    err(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return EXIT_USAGE;
  }
  const { values, positionals } = parsed;

  if (values.version === true) {
    out(`${version()}\n`);
    return EXIT_OK;
  }
  const [name, ...args] = positionals;
  if (values.help === true || name === undefined) {
    out(helpText(commands));
    return EXIT_OK;
  }

  const command = commands.find((c) => c.name === name);
  if (!command) {
    err(`error: unknown command "${name}"\n${helpText(commands)}`);
    return EXIT_USAGE;
  }

  let tz = 'UTC';
  const rawTz = typeof values.tz === 'string' ? values.tz : env.TIDEPOOL_TZ?.trim() || undefined;
  if (rawTz !== undefined) {
    const zone = rawTz.trim();
    if (zone === '' || !isValidTimeZone(zone)) {
      err(`error: invalid time zone "${rawTz}"; use an IANA zone such as Europe/Berlin or UTC\n`);
      return EXIT_USAGE;
    }
    tz = new Intl.DateTimeFormat(undefined, { timeZone: zone }).resolvedOptions().timeZone;
  }

  const rawTimeout = typeof values.timeout === 'string' ? values.timeout : env.TIDEPOOL_TIMEOUT?.trim() || undefined;
  let timeoutMs = 30_000;
  if (rawTimeout !== undefined) {
    const parsedMs = parseDuration(rawTimeout);
    if (parsedMs === undefined) {
      err(`error: invalid timeout "${rawTimeout}"; use e.g. 30s, 500ms, 2m or 0 to disable\n`);
      return EXIT_USAGE;
    }
    timeoutMs = parsedMs;
  }

  const rawUrl = typeof values.url === 'string' ? values.url : env.TIDEPOOL_URL;
  // A command that never calls the API (needsApi: false) runs without a URL, e.g. from a shell profile.
  const baseUrl = command.needsApi === false ? '' : rawUrl?.trim().replace(/\/+$/, '');
  if (baseUrl === undefined || (baseUrl === '' && command.needsApi !== false)) {
    err('error: no API URL; pass --url or set TIDEPOOL_URL\n');
    return EXIT_USAGE;
  }

  // The signal stays live until the body is read, so a stalled body times out too.
  const timedFetch: typeof fetch = (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(
        new TimeoutError(`request to ${baseUrl} timed out after ${formatDuration(timeoutMs)} (raise it with --timeout or TIDEPOOL_TIMEOUT)`),
      );
    }, timeoutMs);
    timer.unref();
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    return doFetch(input, { ...init, signal });
  };

  try {
    return await command.run({ baseUrl, env, args, argv, tz, commands, fetch: timeoutMs === 0 ? doFetch : timedFetch, out, err, now, stdin, writeFile, readFile, sleep });
  } catch (e) {
    return handleError(e, err);
  }
}
