import { z } from 'zod';
import type { Db } from './db.js';
import { timestamp } from './domain/timestamp.js';
import { offsetQuerySchema } from './validation.js';
import type { SecretBox } from './webhook-secrets.js';

export type ChannelRow = {
  id: number;
  team: string;
  kind: 'email' | 'slack';
  name: string;
  address: string | null;
  webhook_url: string | null;
  created_at: string;
  updated_at: string;
};

export type Channel =
  | { id: number; team: string; kind: 'email'; name: string; address: string; created_at: string; updated_at: string }
  | { id: number; team: string; kind: 'slack'; name: string; webhook_url_set: true; created_at: string; updated_at: string };

/** A channel with its Slack webhook URL decrypted. For the escalation sender only; never return it from the API. */
export type ChannelTarget =
  | { id: number; team: string; kind: 'email'; name: string; address: string }
  | { id: number; team: string; kind: 'slack'; name: string; webhook_url: string };

export const CHANNEL_KINDS = ['email', 'slack'] as const;
const LIMIT_MSG = 'limit must be an integer between 1 and 100';
export const listQuerySchema = z.object({
  kind: z.enum(CHANNEL_KINDS).optional(),
  since: timestamp('since').optional(),
  limit: z.coerce.number({ message: LIMIT_MSG }).int(LIMIT_MSG).min(1, LIMIT_MSG).max(100, LIMIT_MSG).optional(),
  offset: offsetQuerySchema.optional(),
  order: z.enum(['asc', 'desc'], { message: 'order must be asc or desc' }).optional(),
  q: z.string().trim().min(1).max(64).optional(),
}).strict();

/** On create, a supplied name is trimmed and must not be blank; an omitted one defaults to ''. */
const createName = z.string().trim().min(1).max(64);
const address = z.string().max(254).email();
const webhookUrl = z
  .string()
  .max(2000)
  .refine(
    (v) => {
      try {
        const u = new URL(v);
        return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && u.pathname.startsWith('/services/');
      } catch {
        return false;
      }
    },
    { message: 'must be an https://hooks.slack.com/services/ URL' },
  );

export const createSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('email'), address, name: createName.optional().default('') }),
  z.object({ kind: z.literal('slack'), webhook_url: webhookUrl, name: createName.optional().default('') }),
]);

export const patchSchema = z
  .object({ kind: z.unknown(), name: createName, address, webhook_url: webhookUrl })
  .partial()
  .superRefine((v, ctx) => {
    if ('kind' in v) ctx.addIssue({ code: 'custom', path: ['kind'], message: 'kind cannot be changed' });
    else if (Object.keys(v).length === 0) ctx.addIssue({ code: 'custom', message: 'at least one field required' });
  });

export const COLUMNS = 'id, team, kind, name, address, webhook_url, created_at, updated_at';

/** API shape of a row. The Slack webhook URL is never part of it. */
export function toApi(row: ChannelRow): Channel {
  if (row.kind === 'email') {
    return {
      id: row.id,
      team: row.team,
      kind: 'email',
      name: row.name,
      address: row.address ?? '',
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
  return { id: row.id, team: row.team, kind: 'slack', name: row.name, webhook_url_set: true, created_at: row.created_at, updated_at: row.updated_at };
}

/** Channels of a team ordered by id, Slack URLs decrypted. Throws if a URL cannot be decrypted. */
export function loadChannelsForTeam(db: Db, box: SecretBox, team: string): ChannelTarget[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM notification_channels WHERE team = ? ORDER BY id`)
    .all(team) as ChannelRow[];
  return rows.map((r) =>
    r.kind === 'email'
      ? { id: r.id, team: r.team, kind: 'email', name: r.name, address: r.address ?? '' }
      : { id: r.id, team: r.team, kind: 'slack', name: r.name, webhook_url: box.decrypt(r.webhook_url ?? '') },
  );
}
