import { parseArgs } from 'node:util';
import { createClient, type IncidentPatch } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import type { Severity } from '../types.js';
import type { Subcommand } from './incidents.js';
import { SEVERITIES } from './incidents-list.js';

const usage =
  'tidepool incidents edit <id> [--title <t>] [--severity SEV1..SEV4] [--responder <name> | --clear-responder] [--json]';

export const incidentsEdit: Subcommand = {
  name: 'edit',
  summary: "Edit an incident's title, severity or responder",
  usage,
  async run(ctx, rest) {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          title: { type: 'string' },
          severity: { type: 'string' },
          responder: { type: 'string' },
          'clear-responder': { type: 'boolean' },
          json: { type: 'boolean' },
        },
        allowPositionals: true,
      });
    } catch {
      throw new UsageError(`usage: ${usage}`);
    }
    const { values, positionals } = parsed;

    const rawId = positionals[0];
    if (positionals.length !== 1 || rawId === undefined || !/^[1-9]\d*$/.test(rawId)) {
      throw new UsageError(`usage: ${usage}`);
    }
    const id = Number(rawId);

    const patch: IncidentPatch = {};
    if (values.title !== undefined) {
      const title = values.title.trim();
      if (title === '') throw new UsageError(`usage: ${usage}`);
      patch.title = title;
    }
    if (values.severity !== undefined) {
      const severity = values.severity.toUpperCase();
      if (!(SEVERITIES as string[]).includes(severity)) {
        throw new UsageError(`invalid --severity "${values.severity}"; allowed: ${SEVERITIES.join(', ')}`);
      }
      patch.severity = severity as Severity;
    }
    if (values.responder !== undefined && values['clear-responder'] === true) {
      throw new UsageError(`--responder and --clear-responder cannot be combined\nusage: ${usage}`);
    }
    if (values.responder !== undefined) {
      const responder = values.responder.trim();
      if (responder === '') throw new UsageError(`usage: ${usage}`);
      patch.responder = responder;
    } else if (values['clear-responder'] === true) {
      patch.responder = null;
    }
    if (Object.keys(patch).length === 0) {
      throw new UsageError(`at least one of --title, --severity, --responder, --clear-responder is required\nusage: ${usage}`);
    }

    const actor = ctx.env.TIDEPOOL_USER?.trim() || undefined;
    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident;
    try {
      incident = await client.updateIncident(id, patch, actor === undefined ? undefined : { actor });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: incident ${id} not found\n`);
        return 1;
      }
      // Status 0 is a network failure; leave that to the shared handler.
      if (e instanceof ApiError && e.status > 0) {
        ctx.err(`error: ${e.message}\n`);
        return 1;
      }
      throw e;
    }

    if (values.json === true) {
      ctx.out(JSON.stringify(incident, null, 2) + '\n');
      return 0;
    }
    ctx.out(`updated #${incident.id} ${incident.severity} — ${incident.title}\n`);
    ctx.out(`responder ${incident.responder ?? '(none)'}\n`);
    return 0;
  },
};
