import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import { resolveService } from '../resolve.js';
import type { Severity } from '../types.js';
import type { Subcommand } from './incidents.js';
import { SEVERITIES } from './incidents-list.js';

const usage = 'tidepool incidents create --service <name|id> --severity SEV1..SEV4 --title <text> [--responder <name>] [--json]';

export const incidentsCreate: Subcommand = {
  name: 'create',
  summary: 'Create an incident',
  usage,
  async run(ctx, rest) {
    let values;
    try {
      ({ values } = parseArgs({
        args: rest,
        options: {
          url: { type: 'string' },
          tz: { type: 'string' },
          service: { type: 'string' },
          severity: { type: 'string' },
          title: { type: 'string' },
          responder: { type: 'string' },
          json: { type: 'boolean' },
        },
        allowPositionals: false,
      }));
    } catch {
      throw new UsageError(`usage: ${usage}`);
    }

    if (values.service === undefined || values.severity === undefined || values.title === undefined) {
      throw new UsageError(`usage: ${usage}`);
    }
    const serviceRef = values.service.trim();
    const title = values.title.trim();
    if (serviceRef === '' || title === '') throw new UsageError(`usage: ${usage}`);
    let responder: string | undefined;
    if (values.responder !== undefined) {
      responder = values.responder.trim();
      if (responder === '') throw new UsageError(`usage: ${usage}`);
    }
    const severity = values.severity.toUpperCase();
    if (!(SEVERITIES as string[]).includes(severity)) {
      throw new UsageError(`invalid --severity "${values.severity}"; allowed: ${SEVERITIES.join(', ')}`);
    }

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    const service = await resolveService(client, serviceRef);
    let incident;
    try {
      incident = await client.createIncident({
        service_id: service.id,
        title,
        severity: severity as Severity,
        ...(responder === undefined ? {} : { responder }),
      });
    } catch (e) {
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
    ctx.out(`created #${incident.id} ${incident.severity} — ${incident.title}\n`);
    ctx.out(`service ${service.name}\n`);
    ctx.out(`responder ${incident.responder ?? '(none)'}\n`);
    if (incident.severity_capped_from) {
      ctx.out(`note: severity capped from ${incident.severity_capped_from} to ${incident.severity}: service is in planned maintenance\n`);
    }
    return 0;
  },
};
