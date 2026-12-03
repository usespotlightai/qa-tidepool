import { createClient } from '../client.js';
import type { Command, Context } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import type { Severity } from '../types.js';

const USAGE_LINE = 'tidepool import <file|->';
const USAGE = [
  `Usage: ${USAGE_LINE}`,
  '',
  'Creates an incident from the JSON written by `tidepool export <id>` and replays its notes,',
  'oldest first. `-` reads the file from stdin. The severity is preserved even if the service',
  'is in maintenance.',
  '',
  'Not imported: status (the new incident starts triggered, now), timestamps, owner,',
  'escalations, status-change entries, postmortem and action items.',
  '',
].join('\n');

const SEVERITIES: Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

type Note = { body: string; author?: string; at: string; id: number };
type Parsed = {
  incident: { service_id: number; title: string; severity: Severity; responder?: string; force_severity: true };
  notes: Note[];
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function bad(problem: string): UsageError {
  return new UsageError(`invalid export file: ${problem}`);
}

export function parseExport(text: string, warn: (msg: string) => void = () => undefined): Parsed {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad('not valid JSON');
  }
  if (!isRecord(data)) throw bad('expected a JSON object');
  if (data.version !== 1) throw bad('version must be 1');
  const inc = data.incident;
  if (!isRecord(inc)) throw bad('missing incident');
  const serviceId = inc.service_id;
  if (typeof serviceId !== 'number' || !Number.isInteger(serviceId) || serviceId <= 0) {
    throw bad('incident.service_id must be a positive integer');
  }
  const title = typeof inc.title === 'string' ? inc.title.trim() : '';
  if (title === '') throw bad('incident.title must be a non-empty string');
  const severity = SEVERITIES.find((s) => s === inc.severity);
  if (severity === undefined) throw bad('incident.severity must be SEV1, SEV2, SEV3 or SEV4');
  const incident: Parsed['incident'] = { service_id: serviceId, title, severity, force_severity: true };
  // `assignee` is the deprecated name in export files written before the rename.
  const name = (key: 'responder' | 'assignee'): string | undefined => {
    const v = inc[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || v.trim() === '') throw bad(`incident.${key} must be a non-empty string`);
    return v;
  };
  const responder = name('responder');
  const legacy = name('assignee');
  if (responder !== undefined && legacy !== undefined && responder !== legacy) {
    throw bad('incident.responder and incident.assignee must match');
  }
  if (legacy !== undefined && responder === undefined) {
    warn('warning: incident.assignee is deprecated; use incident.responder\n');
  }
  const chosen = responder ?? legacy;
  if (chosen !== undefined) incident.responder = chosen;
  const timeline = data.timeline ?? [];
  if (!Array.isArray(timeline)) throw bad('timeline must be an array');
  const notes: Note[] = [];
  for (const raw of timeline as unknown[]) {
    if (!isRecord(raw) || raw.kind !== 'note') continue;
    if (typeof raw.body !== 'string' || raw.body.trim() === '') continue;
    const note: Note = {
      body: raw.body,
      at: typeof raw.created_at === 'string' ? raw.created_at : '',
      id: typeof raw.id === 'number' ? raw.id : 0,
    };
    if (typeof raw.author === 'string' && raw.author !== '') note.author = raw.author;
    notes.push(note);
  }
  notes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id));
  return { incident, notes };
}

async function readStdin(stdin: Context['stdin']): Promise<string> {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

export const importCommand: Command = {
  name: 'import',
  summary: 'Create an incident from an export file',
  usage: USAGE_LINE,
  async run(ctx) {
    const positionals = ctx.args;
    if (positionals.length !== 1) {
      throw new UsageError(`usage: ${USAGE_LINE}\n\n${USAGE}`);
    }
    const file = positionals[0] as string;

    let text: string;
    if (file === '-') {
      if (ctx.stdin.isTTY === true) throw new UsageError(`usage: ${USAGE_LINE}`);
      text = await readStdin(ctx.stdin);
    } else {
      const readFile = ctx.readFile;
      if (readFile === undefined) throw new Error('no file reader available');
      try {
        text = await readFile(file);
      } catch (e) {
        throw new UsageError(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const { incident, notes } = parseExport(text, ctx.err);

    const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    // Creating is not retried on 429: nothing exists yet, so rerunning is safe.
    const creator = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const created = await creator.createIncident(incident);

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch, retry429: { sleep, max: 3 } });
    for (const [i, note] of notes.entries()) {
      try {
        await client.addNote(created.id, note.author ? { body: note.body, author: note.author } : { body: note.body });
      } catch (e) {
        const msg = e instanceof ApiError || e instanceof Error ? e.message : String(e);
        ctx.err(`error: note ${i + 1} of ${notes.length} failed: ${msg}\n`);
        ctx.err(`incident ${created.id} was created; add the remaining notes by hand\n`);
        return 1;
      }
    }
    ctx.out(`created incident ${created.id}\n`);
    return 0;
  },
};
