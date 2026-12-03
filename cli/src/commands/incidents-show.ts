import { parseArgs } from 'node:util';
import { createClient } from '../client.js';
import { ApiError, UsageError } from '../errors.js';
import { formatTime } from '../format.js';
import type { Subcommand } from './incidents.js';

const usage = 'tidepool incidents show <id> [--json]';

function time(s: string): number {
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function oldestFirst<T extends { id: number; created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => time(a.created_at) - time(b.created_at) || a.id - b.id);
}

export const incidentsShow: Subcommand = {
  name: 'show',
  summary: 'Show an incident with its timeline and escalations',
  usage,
  async run(ctx, rest) {
    let values;
    let positionals;
    try {
      ({ values, positionals } = parseArgs({
        args: rest,
        options: { url: { type: 'string' }, tz: { type: 'string' }, json: { type: 'boolean' } },
        allowPositionals: true,
      }));
    } catch (e) {
      throw new UsageError(`${e instanceof Error ? e.message : String(e)}\n${usage}`);
    }
    const raw = positionals[0];
    if (positionals.length !== 1 || raw === undefined || !/^\d+$/.test(raw) || Number(raw) <= 0) {
      throw new UsageError(`usage: ${usage}`);
    }
    const id = Number(raw);
    const json = values.json === true;

    const client = createClient({ baseUrl: ctx.baseUrl, fetch: ctx.fetch });
    let incident, timeline, escalations, services;
    try {
      [incident, timeline, escalations, services] = await Promise.all([
        client.getIncident(id),
        client.listTimeline(id),
        client.listEscalations(id),
        json ? Promise.resolve([]) : client.listServices(),
      ]);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        ctx.err(`error: incident ${id} not found\n`);
        return 1;
      }
      throw e;
    }

    if (json) {
      ctx.out(JSON.stringify({ incident, timeline, escalations }, null, 2) + '\n');
      return 0;
    }

    const service = services.find((s) => s.id === incident.service_id)?.name ?? `#${incident.service_id}`;
    const owner = incident.owner_email === null ? '-' : `${incident.owner_name ?? '-'} <${incident.owner_email}>`;
    const t = (s: string | null) => (s === null ? '-' : formatTime(s, ctx.tz));
    const section = (lines: string[]) => (lines.length === 0 ? '  (none)\n' : lines.map((l) => `  ${l}\n`).join(''));

    ctx.out(
      `#${incident.id} ${incident.title}\n` +
        `Severity      ${incident.severity}\n` +
        `Status        ${incident.status}\n` +
        `Service       ${service}\n` +
        `Responder      ${incident.responder ?? '-'}\n` +
        `Owner         ${owner}\n` +
        `Created       ${t(incident.created_at)}\n` +
        `Acknowledged  ${t(incident.acknowledged_at)}\n` +
        `Acknowledged by ${incident.acknowledged_by ?? '-'}\n` +
        `Resolved      ${t(incident.resolved_at)}\n` +
        '\nTimeline\n' +
        section(oldestFirst(timeline).map((e) => `${formatTime(e.created_at, ctx.tz)}  ${e.kind}  ${e.author ?? '-'}  ${e.body}`)) +
        '\nEscalations\n' +
        section(oldestFirst(escalations).map((e) => `${formatTime(e.created_at, ctx.tz)}  ${e.from_name} -> ${e.to_name} <${e.to_email}>`)),
    );
    return 0;
  },
};
