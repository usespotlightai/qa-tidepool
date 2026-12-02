import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Db } from './db.js';

const PREFIX = 'enc:v1:';
const KEY_ERROR =
  'TIDEPOOL_SECRET_KEY must be 32 bytes, given as 64 hex characters or base64 (generate one with: openssl rand -base64 32)';

export class SecretKeyMissingError extends Error {
  constructor() {
    super('TIDEPOOL_SECRET_KEY is not set; cannot store webhook secrets');
    this.name = 'SecretKeyMissingError';
  }
}

export type SecretBox = {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
};

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

/** Parses the key: 64 hex characters, else standard or url-safe base64; must be exactly 32 bytes. */
export function parseKey(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) throw new Error(KEY_ERROR);
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, 'hex');
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    const key = Buffer.from(value, 'base64');
    if (key.length === 32) return key;
  }
  throw new Error(KEY_ERROR);
}

export function createSecretBox(key: Buffer | null): SecretBox {
  return {
    encrypt(plain) {
      if (!key) throw new SecretKeyMissingError();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return `${PREFIX}${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
    },
    decrypt(stored) {
      if (!isEncrypted(stored)) return stored; // legacy plaintext, until migrated
      if (!key) throw new SecretKeyMissingError();
      const [iv, tag, ct] = stored.slice(PREFIX.length).split(':');
      if (iv === undefined || tag === undefined || ct === undefined) throw new Error('malformed encrypted secret');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

export function hasWebhooks(db: Db): boolean {
  return db.prepare('SELECT 1 FROM webhook_subscriptions LIMIT 1').get() !== undefined;
}

export function hasSlackChannels(db: Db): boolean {
  return db.prepare("SELECT 1 FROM notification_channels WHERE kind = 'slack' LIMIT 1").get() !== undefined;
}

/** Throws when webhooks or Slack channels already exist but no key is configured (startup rule). */
export function assertKeyForExistingWebhooks(db: Db, key: Buffer | null): void {
  if (key) return;
  if (hasWebhooks(db)) {
    throw new Error('TIDEPOOL_SECRET_KEY is not set but webhook subscriptions exist; refusing to start');
  }
  if (hasSlackChannels(db)) {
    throw new Error('TIDEPOOL_SECRET_KEY is not set but Slack notification channels exist; refusing to start');
  }
}

/** Encrypts every plaintext secret in one transaction. Idempotent; returns the number migrated. */
export function migrateWebhookSecrets(db: Db, box: SecretBox): number {
  return db.transaction((): number => {
    const rows = db.prepare('SELECT id, secret FROM webhook_subscriptions').all() as { id: number; secret: string }[];
    const update = db.prepare('UPDATE webhook_subscriptions SET secret = ? WHERE id = ?');
    let count = 0;
    for (const row of rows) {
      if (isEncrypted(row.secret)) continue;
      update.run(box.encrypt(row.secret), row.id);
      count++;
    }
    return count;
  })();
}
