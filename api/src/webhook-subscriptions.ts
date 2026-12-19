import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { allowPrivate, checkWebhookUrl } from './webhook-url-guard.js';

export const EVENT_TYPES = [
  'incident.created',
  'incident.acknowledged',
  'incident.resolved',
  'incident.reopened',
  'incident.escalated',
  'budget.alert',
  'maintenance.started',
] as const;

export type SubscriptionRow = {
  id: number;
  url: string;
  secret: string;
  event_types: string;
  service_id: number | null;
  paused: number;
  description: string;
  created_at: string;
  updated_at: string;
};

export type Subscription = {
  id: number;
  url: string;
  event_types: string[];
  service_id: number | null;
  paused: boolean;
  description: string;
  secret_set: true;
  created_at: string;
  updated_at: string;
};

const url = z
  .string()
  .max(2000)
  .refine(
    (v) => {
      try {
        const p = new URL(v).protocol;
        return p === 'http:' || p === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'must be an http or https URL' },
  )
  .superRefine((v, ctx) => {
    if (allowPrivate()) return;
    const msg = checkWebhookUrl(v);
    if (msg && msg !== 'must be an http or https URL') ctx.addIssue({ code: 'custom', message: msg });
  });
const eventTypes = z
  .array(z.enum(EVENT_TYPES))
  .min(1)
  .transform((v) => [...new Set(v)]);
const serviceId = z.number().int().positive().nullable();
const description = z.string().trim().max(200);
const secret = z.string().min(16).max(256);

export const createSchema = z.object({
  url,
  event_types: eventTypes,
  service_id: serviceId.default(null),
  description: description.default(''),
  paused: z.boolean().default(false),
  secret: secret.optional(),
});

export const patchSchema = z
  .object({ url, event_types: eventTypes, service_id: serviceId, description, paused: z.boolean(), secret })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

export const listQuery = z.object({
  service_id: z.coerce.number().int().positive().optional(),
  paused: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  event_type: z.enum(EVENT_TYPES).optional(),
  q: z.string().trim().min(1).optional(),
});

export const generateSecret = (): string => randomBytes(32).toString('hex');

/** API shape of a row. The secret is never part of it. */
export function toApi(row: SubscriptionRow): Subscription {
  return {
    id: row.id,
    url: row.url,
    event_types: JSON.parse(row.event_types) as string[],
    service_id: row.service_id,
    paused: row.paused === 1,
    description: row.description,
    secret_set: true,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
