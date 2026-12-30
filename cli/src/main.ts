import { readFileSync } from 'node:fs';
import { readFile as readFileAsync, writeFile as fsWriteFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ApiError, DeadlineError, TimeoutError, UsageError } from './errors.js';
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
    '  --deadline <dur>  Overall command deadline (default: $TIDEPOOL_DEADLINE, else 60s; 0 disables)',
    '  -h, --help     Show help',
    '  --version      Show version',
    '',
    'Exit codes: 0 ok, 1 runtime or API error, 2 usage error',
    '',
  );
  return lines.join('\n');
}

const RUNBOOK_HINT = 'see RUNBOOK "tidepool CLI hangs or fails"';

/** One line saying what to try for a failed API call; undefined where nothing useful can be said. */
export function hintFor(e: unknown, ctx: { baseUrl: string; timeoutMs: number }): string | undefined {
  // TimeoutError is an ApiError with status 0, so it must come before the unreachable case.
  if (e instanceof TimeoutError) {
    return `hint: the API is slow or down; retry, or raise --timeout (now ${formatDuration(ctx.timeoutMs)}); ${RUNBOOK_HINT}`;
  }
  if (!(e instanceof ApiError)) return undefined;
  if (e.status === 0) return `hint: check TIDEPOOL_URL / --url, and that the API answers: curl ${ctx.baseUrl}/healthz`;
  if (e.status === 429) return 'hint: rate limited (100 req/min per IP); wait the Retry-After time and retry';
  if (e.status >= 500) return `hint: the API failed; check its health with curl ${ctx.baseUrl}/healthz and retry; see RUNBOOK`;
  return undefined;
}

export function handleError(e: unknown, err: (s: string) => void, ctx: { baseUrl: string; timeoutMs: number }): number {
  if (e instanceof UsageError) {
    err(`error: ${e.message}\n`);
    return EXIT_USAGE;
  }
  if (e instanceof ApiError) {
    const suffix = e.status > 0 && !e.message.includes(String(e.status)) ? ` (HTTP ${e.status})` : '';
    err(`error: ${e.message}${suffix}\n`);
    const hint = hintFor(e, ctx);
    if (hint !== undefined) err(`${hint}\n`);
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
  const commands = io.commands ?? defaultCommands;

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        url: { type: 'string' },
        tz: { type: 'string' },
        timeout: { type: 'string' },
        deadline: { type: 'string' },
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

  const rawDeadline = typeof values.deadline === 'string' ? values.deadline : env.TIDEPOOL_DEADLINE?.trim() || undefined;
  let deadlineMs = 60_000;
  if (rawDeadline !== undefined) {
    const parsedMs = parseDuration(rawDeadline);
    if (parsedMs === undefined) {
      err(`error: invalid deadline "${rawDeadline}"; use e.g. 30s, 500ms, 2m or 0 to disable\n`);
      return EXIT_USAGE;
    }
    deadlineMs = parsedMs;
  }

  const rawUrl = typeof values.url === 'string' ? values.url : env.TIDEPOOL_URL;
  // A command that never calls the API (needsApi: false) runs without a URL, e.g. from a shell profile.
  const baseUrl = command.needsApi === false ? '' : rawUrl?.trim().replace(/\/+$/, '');
  if (baseUrl === undefined || (baseUrl === '' && command.needsApi !== false)) {
    err('error: no API URL; pass --url or set TIDEPOOL_URL\n');
    return EXIT_USAGE;
  }

  // The overall deadline starts just before the command runs, so usage errors never consume it.
  const deadline = new AbortController();
  let deadlineFired = false;
  const deadlineMessage = `error: command exceeded the overall deadline of ${formatDuration(deadlineMs)} (raise it with --deadline or TIDEPOOL_DEADLINE)\n`;
  const deadlineHint = `hint: the command took too long overall; raise --deadline (now ${formatDuration(deadlineMs)}) or set TIDEPOOL_DEADLINE, 0 disables it; ${RUNBOOK_HINT}\n`;
  const cmdOut = (s: string) => {
    if (!deadlineFired) out(s);
  };
  const cmdErr = (s: string) => {
    if (!deadlineFired) err(s);
  };

  // Aborts when the deadline passes, so a 429 wait ends at once.
  const abortableSleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const signal = deadline.signal;
      if (signal.aborted) return reject(signal.reason);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  const sleepFn = io.sleep;
  const cmdSleep = (ms: number) => {
    if (sleepFn === undefined) return abortableSleep(ms);
    return Promise.race([
      sleepFn(ms),
      new Promise<void>((_res, rej) => {
        if (deadline.signal.aborted) rej(deadline.signal.reason);
        deadline.signal.addEventListener('abort', () => rej(deadline.signal.reason), { once: true });
      }),
    ]);
  };

  // The signal stays live until the body is read, so a stalled body times out too.
  const timedFetch: typeof fetch = (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(
        new TimeoutError(`request to ${baseUrl} timed out after ${formatDuration(timeoutMs)} (raise it with --timeout or TIDEPOOL_TIMEOUT)`),
      );
    }, timeoutMs);
    timer.unref();
    const signals = [controller.signal, deadline.signal];
    if (init?.signal) signals.push(init.signal);
    return doFetch(input, { ...init, signal: AbortSignal.any(signals) });
  };
  const deadlineFetch: typeof fetch = (input, init) => {
    const signals = init?.signal ? [init.signal, deadline.signal] : [deadline.signal];
    return doFetch(input, { ...init, signal: AbortSignal.any(signals) });
  };
  const baseFetch = timeoutMs === 0 ? (deadlineMs === 0 ? doFetch : deadlineFetch) : timedFetch;

  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<'deadline'>((resolve) => {
    if (deadlineMs === 0) return;
    timer = setTimeout(() => {
      deadlineFired = true;
      deadline.abort(new DeadlineError(deadlineMessage));
      resolve('deadline');
    }, deadlineMs);
    timer.unref();
  });

  try {
    const run = command.run({ baseUrl, env, args, argv, tz, commands, fetch: baseFetch, out: cmdOut, err: cmdErr, now, stdin, writeFile, readFile, sleep: cmdSleep });
    run.catch(() => {});
    const result = await Promise.race([run, expired]);
    if (result === 'deadline') {
      err(deadlineMessage + deadlineHint);
      return EXIT_ERROR;
    }
    return result;
  } catch (e) {
    if (deadlineFired) {
      err(deadlineMessage + deadlineHint);
      return EXIT_ERROR;
    }
    return handleError(e, err, { baseUrl, timeoutMs });
  } finally {
    clearTimeout(timer);
  }
}
