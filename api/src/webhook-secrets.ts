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
  /** True for plaintext, or a value only the previous key can read. Throws if neither key reads it. */
  needsRewrite(stored: string): boolean;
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

/** Parses TIDEPOOL_SECRET_KEY_PREVIOUS: null when unset or empty. */
export function parsePreviousKey(raw: string | undefined): Buffer | null {
  if (!raw?.trim()) return null;
  try {
    return parseKey(raw);
  } catch {
    throw new Error(KEY_ERROR.replace('TIDEPOOL_SECRET_KEY', 'TIDEPOOL_SECRET_KEY_PREVIOUS'));
  }
}

/** Startup rule: a previous key without a current key is a misconfiguration. */
export function assertPreviousKeyConfig(key: Buffer | null, previousKey: Buffer | null): void {
  if (previousKey && !key) throw new Error('TIDEPOOL_SECRET_KEY_PREVIOUS is set but TIDEPOOL_SECRET_KEY is not');
}

function decryptWith(key: Buffer, stored: string): string {
  const [iv, tag, ct] = stored.slice(PREFIX.length).split(':');
  if (iv === undefined || tag === undefined || ct === undefined) throw new Error('malformed encrypted secret');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

export function createSecretBox(key: Buffer | null, previousKey: Buffer | null = null): SecretBox {
  /** Decrypts with the current key, then the previous one; reports which key worked. */
  function open(stored: string): { plain: string; usedPrevious: boolean } {
    if (!key) throw new SecretKeyMissingError();
    try {
      return { plain: decryptWith(key, stored), usedPrevious: false };
    } catch (err) {
      if (!previousKey) throw err;
      try {
        return { plain: decryptWith(previousKey, stored), usedPrevious: true };
      } catch {
        throw err;
      }
    }
  }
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
      return open(stored).plain;
    },
    needsRewrite(stored) {
      if (!isEncrypted(stored)) return true;
      return open(stored).usedPrevious;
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

/**
 * Re-encrypts, in one transaction, every webhook secret and Slack URL that is plaintext or only
 * readable with the previous key. Rows readable under neither key are logged and left untouched.
 */
export function reencryptSecrets(db: Db, box: SecretBox): { rewritten: number; failed: number } {
  const targets = [
    { table: 'webhook_subscriptions', column: 'secret', where: '' },
    { table: 'notification_channels', column: 'webhook_url', where: " WHERE kind = 'slack' AND webhook_url IS NOT NULL" },
  ];
  return db.transaction(() => {
    let rewritten = 0;
    let failed = 0;
    for (const { table, column, where } of targets) {
      const rows = db.prepare(`SELECT id, ${column} AS value FROM ${table}${where}`).all() as { id: number; value: string }[];
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
      for (const row of rows) {
        try {
          if (!box.needsRewrite(row.value)) continue;
          update.run(box.encrypt(box.decrypt(row.value)), row.id);
          rewritten++;
        } catch {
          failed++;
          console.error(JSON.stringify({ event: 'secrets.reencrypt_failed', table, id: row.id }));
        }
      }
    }
    return { rewritten, failed };
  })();
}
