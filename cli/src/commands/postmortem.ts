import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';

const USAGE = 'tidepool postmortem <incident id> [--json]';

export const postmortemCommand: Command = {
  name: 'postmortem',
  summary: 'Show the postmortem of an incident',
  usage: USAGE,
  async run(ctx) {
    const positionals = ctx.args.filter((a) => a !== '--json');
    const raw = positionals[0];
    if (positionals.length !== 1 || raw === undefined || !/^\d+$/.test(raw) || Number(raw) <= 0) {
      throw new UsageError(`usage: ${USAGE}`);
    }
    const json = ctx.argv.includes('--json');

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let postmortem, items;
    try {
      postmortem = await client.getIncidentPostmortem(Number(raw));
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
