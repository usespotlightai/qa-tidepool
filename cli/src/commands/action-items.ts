import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { UsageError } from '../errors.js';
import { table } from '../format.js';

const USAGE = 'tidepool action-items [--overdue] [--owner <email>] [--json]';

export const actionItemsCommand: Command = {
  name: 'action-items',
  summary: 'List open action items across postmortems',
  usage: USAGE,
  async run(ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          json: { type: 'boolean' },
          overdue: { type: 'boolean' },
          owner: { type: 'string' },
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
    const { values } = parsed;
    // positionals[0] is "action-items".
    if (parsed.positionals.length !== 1) throw new UsageError(`usage: ${USAGE}`);
    const owner = values.owner?.trim();
    if (owner === '') throw new UsageError(`--owner must not be empty\nusage: ${USAGE}`);
    const overdue = values.overdue === true;
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    // Without a status the API also returns done items, so ask for open ones explicitly.
    const items = await client.listAllActionItems({ status: 'open', overdue, owner });
    if (values.json === true) ctx.out(JSON.stringify(items, null, 2) + '\n');
    else if (items.length === 0) ctx.out(`no open action items${owner === undefined ? '' : ` for ${owner}`}${overdue ? ' (overdue)' : ''}\n`);
    else
      ctx.out(
        table(
          items.map((i) => ({ id: String(i.id), due: i.due_date, overdue: i.overdue ? 'OVERDUE' : '', owner: i.owner_email, incident: `#${i.incident_id}`, service: i.service_name, title: i.title })),
          [
            { header: 'ID', key: 'id' },
            { header: 'DUE', key: 'due' },
            { header: 'OVERDUE', key: 'overdue' },
            { header: 'OWNER', key: 'owner' },
            { header: 'INCIDENT', key: 'incident' },
            { header: 'SERVICE', key: 'service' },
            { header: 'TITLE', key: 'title' },
          ],
        ),
      );
    return 0;
  },
};
