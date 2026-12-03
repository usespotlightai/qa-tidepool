import type { Hono } from 'hono';
import type { Db } from '../db.js';
import type { SecretBox } from '../webhook-secrets.js';
import type { Resolver } from '../webhook-url-guard.js';

export type RouteDeps = {
  db: Db;
  now: () => Date;
  secrets: SecretBox;
  webhookFetch: typeof fetch;
  webhookResolve?: Resolver;
  webhookTimeoutMs?: number;
  sloBurnThreshold: number;
};

export type RegisterFn = (app: Hono, deps: RouteDeps) => void;
