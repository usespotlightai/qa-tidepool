import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import type { Command } from '../commands.js';
import { ApiError, UsageError } from '../errors.js';
import { table } from '../format.js';
import { resolveService } from '../resolve.js';

const USAGE = 'tidepool action-items [--overdue] [--done] [--owner <email>] [--service <name|id>] [--team <name>] [--json]\n       tidepool action-items done <id> [--json]\n       tidepool action-items reopen <id> [--json]';

export const actionItemsCommand: Command = {
  name: 'action-items',
  summary: 'List open (or, with --done, completed) action items across postmortems, or mark one done or reopen it',
  usage: USAGE,
  // Keep in step with the dispatch in run.
  subcommands: ['done', 'reopen'],
  async run(ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args: ctx.argv,
        options: {
          json: { type: 'boolean' },
          overdue: { type: 'boolean' },
          done: { type: 'boolean' },
          owner: { type: 'string' },
          service: { type: 'string' },
          team: { type: 'string' },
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
    const sub = parsed.positionals[1];
    if (sub === 'done' || sub === 'reopen') {
      const raw = parsed.positionals[2];
      if (parsed.positionals.length !== 3 || raw === undefined || !/^[1-9]\d*$/.test(raw) || values.overdue !== undefined || values.done !== undefined || values.owner !== undefined || values.service !== undefined || values.team !== undefined) {
        throw new UsageError(`usage: ${USAGE}`);
      }
      const id = Number(raw);
      const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
      try {
        const item = await client.setActionItemStatus(id, sub === 'done' ? 'done' : 'open');
        ctx.out(values.json === true ? JSON.stringify(item, null, 2) + '\n' : `#${item.id} ${sub === 'done' ? 'done' : 'reopened'} — ${item.title}\n`);
        return 0;
      } catch (e) {
        // Status 0 is a network failure; leave that to the shared handler.
        if (e instanceof ApiError && e.status > 0) {
          ctx.err(`error: ${e.status === 404 ? `action item ${id} not found` : e.message}\n`);
          return 1;
        }
        throw e;
      }
    }
    if (parsed.positionals.length !== 1) throw new UsageError(`usage: ${USAGE}`);
    const owner = values.owner?.trim();
    if (owner === '') throw new UsageError(`--owner must not be empty\nusage: ${USAGE}`);
    const serviceRef = values.service?.trim();
    if (serviceRef === '') throw new UsageError(`--service must not be empty\nusage: ${USAGE}`);
    const team = values.team?.trim();
    if (team === '') throw new UsageError(`--team must not be empty\nusage: ${USAGE}`);
    const overdue = values.overdue === true;
    const done = values.done === true;
    if (done && overdue) throw new UsageError(`--done cannot be combined with --overdue: completed items are never overdue\nusage: ${USAGE}`);
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let service;
    if (serviceRef !== undefined) {
      try {
        service = await resolveService(client, serviceRef);
      } catch (e) {
        // The request asks for exit 1 here, unlike the usual usage error.
        if (e instanceof UsageError) {
          ctx.err(`error: ${e.message}\n`);
          return 1;
        }
        throw e;
      }
    }
    // Without a status the API returns both open and done items, so always ask for one.
    const items = await client.listAllActionItems({ status: done ? 'done' : 'open', overdue, owner, serviceId: service?.id, team });
    if (values.json === true) ctx.out(JSON.stringify(items, null, 2) + '\n');
    else if (items.length === 0) ctx.out(`no ${done ? 'completed' : 'open'} action items${owner === undefined ? '' : ` for ${owner}`}${service === undefined ? '' : ` in ${service.name}`}${team === undefined ? '' : ` in team ${team}`}${overdue ? ' (overdue)' : ''}\n`);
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
