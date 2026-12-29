import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import type { PostmortemState } from '../types.js';

const USAGE = 'tidepool postmortem <incident id> [--json]';
const CREATE_USAGE = 'tidepool postmortem create <incident id> [--json]';
const LIST_USAGE = 'tidepool postmortem list [--state draft|in_review|published] [--json]';
const STATES: PostmortemState[] = ['draft', 'in_review', 'published'];

function parseId(positionals: string[], usage: string): number {
  const raw = positionals[0];
  if (positionals.length !== 1 || raw === undefined || !/^\d+$/.test(raw) || Number(raw) <= 0) {
    throw new UsageError(`usage: ${usage}`);
  }
  return Number(raw);
}

async function create(ctx: Parameters<Command['run']>[0]): Promise<number> {
  const id = parseId(ctx.args.slice(1).filter((a) => a !== '--json'), CREATE_USAGE);
  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  let postmortem;
  try {
    postmortem = await client.createIncidentPostmortem(id);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
      ctx.err(`error: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
  if (ctx.argv.includes('--json')) {
    ctx.out(JSON.stringify(postmortem, null, 2) + '\n');
  } else {
    ctx.out(`Created postmortem #${postmortem.id} for incident #${postmortem.incident_id} (${postmortem.state})\n`);
  }
  return 0;
}

async function list(ctx: Parameters<Command['run']>[0]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: ctx.argv,
      options: {
        json: { type: 'boolean' },
        state: { type: 'string' },
        url: { type: 'string' },
        tz: { type: 'string' },
        timeout: { type: 'string' },
        deadline: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (e) {
    throw new UsageError(`${e instanceof Error ? e.message : 'invalid arguments'}\nusage: ${LIST_USAGE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 2) throw new UsageError(`usage: ${LIST_USAGE}`);
  const state = values.state;
  if (state !== undefined && !STATES.includes(state as PostmortemState)) {
    throw new UsageError(`invalid --state "${state}"; allowed: ${STATES.join(', ')}`);
  }
  const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
  const postmortems = await client.listPostmortems(state === undefined ? {} : { state: state as PostmortemState });
  if (values.json === true) {
    ctx.out(JSON.stringify(postmortems, null, 2) + '\n');
  } else if (postmortems.length === 0) {
    ctx.out(state === undefined ? 'no postmortems\n' : `no ${state} postmortems\n`);
  } else {
    ctx.out(
      table(
        postmortems.map((p) => ({ incident: `#${p.incident_id}`, state: p.state, created: formatTime(p.created_at, ctx.tz) })),
        [
          { header: 'INCIDENT', key: 'incident' },
          { header: 'STATE', key: 'state' },
          { header: 'CREATED', key: 'created' },
        ],
      ),
    );
  }
  return 0;
}

export const postmortemCommand: Command = {
  name: 'postmortem',
  summary: 'Show, create or list postmortems',
  usage: `${USAGE}\n       ${CREATE_USAGE}\n       ${LIST_USAGE}`,
  // Keep in step with the dispatch in run.
  subcommands: ['create', 'list'],
  async run(ctx) {
    if (ctx.args[0] === 'create') return create(ctx);
    if (ctx.args[0] === 'list') return list(ctx);
    const id = parseId(ctx.args.filter((a) => a !== '--json'), USAGE);
    const json = ctx.argv.includes('--json');

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let postmortem, items;
    try {
      postmortem = await client.getIncidentPostmortem(id);
      items = await client.listActionItems(postmortem.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: ${e.message}\n`);
        return 1;
      }
      throw e;
    }

    if (json) {
      ctx.out(JSON.stringify({ postmortem, action_items: items }, null, 2) + '\n');
      return 0;
    }

    const field = (s: string) => (s === '' ? '-' : s);
    const section = (lines: string[]) => (lines.length === 0 ? '  (none)\n' : lines.map((l) => `  ${l}\n`).join(''));
    const actionItems =
      items.length === 0
        ? '  (none)\n'
        : table(
            items.map((i) => ({ title: i.title, owner: i.owner_email, due: i.due_date, status: i.status })),
            [
              { header: 'TITLE', key: 'title' },
              { header: 'OWNER', key: 'owner' },
              { header: 'DUE', key: 'due' },
              { header: 'STATUS', key: 'status' },
            ],
          )
            .split('\n')
            .filter((l) => l !== '')
            .map((l) => `  ${l}\n`)
            .join('');

    ctx.out(
      `Postmortem #${postmortem.id} for incident #${postmortem.incident_id}\n` +
        `State       ${postmortem.state}\n` +
        (postmortem.published_at === null ? '' : `Published   ${formatTime(postmortem.published_at, ctx.tz)}\n`) +
        `Summary     ${field(postmortem.summary)}\n` +
        `Impact      ${field(postmortem.impact)}\n` +
        `Root cause  ${field(postmortem.root_cause)}\n` +
        '\nTimeline\n' +
        section(postmortem.timeline.map((e) => `${formatTime(e.at, ctx.tz)}  ${e.kind}  ${e.text}`)) +
        '\nAction items\n' +
        actionItems,
    );
    return 0;
  },
};
