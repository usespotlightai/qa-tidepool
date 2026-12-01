import { createHmac } from 'node:crypto';
import { allowPrivate, assertPublicHost, type Resolver } from './webhook-url-guard.js';
import type { Db } from './db.js';
import type { SecretBox } from './webhook-secrets.js';
import { eventBody, type DeliveryRow, type EventRow } from './webhook-events.js';

export type DeliveryOptions = {
  now: () => Date;
  fetch: typeof fetch;
  timeoutMs: number;
  maxAttempts: number;
  resolve?: Resolver;
  secrets: SecretBox;
};

export type AttemptRow = {
  id: number;
  delivery_id: number;
  attempt: number;
  started_at: string;
  duration_ms: number;
  status_code: number | null;
  error: string | null;
  succeeded: number;
};

export type DeliveryResult = { delivery: DeliveryRow; attempt: AttemptRow };

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;
const LEASE_GRACE_MS = 5_000;
const MAX_ERROR_LENGTH = 500;

export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function backoffMs(attempt: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
}

type SendRow = DeliveryRow & { url: string; secret: string };

// Atomically takes a lease on a due, pending delivery whose subscription is not paused by pushing
// next_attempt_at past the send timeout. Synchronous, so it completes before any await: an
// overlapping tick cannot claim the same row, and a crash makes it due again once the lease expires.
function claim(db: Db, id: number, opts: Pick<DeliveryOptions, 'now' | 'timeoutMs'>): boolean {
  const now = opts.now();
  const lease = new Date(now.getTime() + opts.timeoutMs + LEASE_GRACE_MS).toISOString();
  const at = now.toISOString();
  const res = db
    .prepare(
      `UPDATE webhook_deliveries SET next_attempt_at = ?, updated_at = ?
       WHERE id = ? AND status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?
         AND EXISTS (SELECT 1 FROM webhook_subscriptions s
                     WHERE s.id = webhook_deliveries.subscription_id AND s.paused = 0)`,
    )
    .run(lease, at, id, at);
  return res.changes === 1;
}

// True when a pending row carries a claim() lease, i.e. a send is (or was just) in flight. A lease
// always has next_attempt_at - updated_at == timeoutMs + LEASE_GRACE_MS; a retry backoff has a gap of
// at least BASE_BACKOFF_MS. Limit: a timeout where timeoutMs + grace equals a backoff step
// (30s * 2^n, e.g. 25s, 55s) makes a pending retry look leased. Absent at the default 10s timeout.
export function isLeased(
  row: Pick<DeliveryRow, 'status' | 'next_attempt_at' | 'updated_at'>,
  timeoutMs: number,
): boolean {
  if (row.status !== 'pending' || row.next_attempt_at === null) return false;
  return Date.parse(row.next_attempt_at) - Date.parse(row.updated_at) === timeoutMs + LEASE_GRACE_MS;
}

export function dueDeliveryIds(db: Db, now: Date, limit: number): number[] {
  const rows = db
    .prepare(
      `SELECT d.id FROM webhook_deliveries d
       JOIN webhook_subscriptions s ON s.id = d.subscription_id
       WHERE d.status = 'pending' AND d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ? AND s.paused = 0
       ORDER BY d.next_attempt_at, d.id LIMIT ?`,
    )
    .all(now.toISOString(), limit) as { id: number }[];
  return rows.map((r) => r.id);
}

async function attemptSend(
  db: Db,
  id: number,
  opts: DeliveryOptions,
  retry: boolean,
): Promise<DeliveryResult | null> {
  const delivery = db
    .prepare(
      `SELECT d.*, s.url AS url, s.secret AS secret FROM webhook_deliveries d
       JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE d.id = ?`,
    )
    .get(id) as SendRow | undefined;
  if (!delivery || delivery.status !== 'pending') return null;
  const event = db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(delivery.event_id) as EventRow;
  const body = eventBody(event);
  const attempt = delivery.attempt_count + 1;

  const started = opts.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs);
  let statusCode: number | null = null;
  let error: string | null = null;
  try {
    if (!allowPrivate()) {
      await assertPublicHost(new URL(delivery.url).hostname, opts.resolve);
    }
    let signature: string;
    try {
      signature = signBody(opts.secrets.decrypt(delivery.secret), body);
    } catch (err) {
      console.error(JSON.stringify({ event: 'webhook.secret_decrypt_failed', id: delivery.subscription_id }));
      throw err;
    }
    const res = await opts.fetch(delivery.url, {
      method: 'POST',
      // Never follow redirects: a 3xx to a private address must not be fetched (SSRF defence).
      redirect: 'manual',
      signal: controller.signal,
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Tidepool-Webhooks/1',
        'X-Tidepool-Event': event.type,
        'X-Tidepool-Delivery': String(delivery.id),
        'X-Tidepool-Timestamp': String(Math.floor(started.getTime() / 1000)),
        'X-Tidepool-Signature': signature,
      },
    });
    statusCode = res.status;
    if (res.status < 200 || res.status > 299) error = `HTTP ${res.status}`;
    await res.body?.cancel().catch(() => undefined);
  } catch (err) {
    error = timedOut ? 'timeout' : (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_LENGTH);
  } finally {
    clearTimeout(timer);
  }
  const finished = opts.now();
  const succeeded = error === null;

  return db.transaction((): DeliveryResult => {
    const attemptId = Number(
      db
        .prepare(
          `INSERT INTO webhook_attempts (delivery_id, attempt, started_at, duration_ms, status_code, error, succeeded)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, attempt, started.toISOString(), finished.getTime() - started.getTime(), statusCode, error, succeeded ? 1 : 0)
        .lastInsertRowid,
    );
    let status: DeliveryRow['status'];
    let next: string | null = null;
    if (succeeded) status = 'succeeded';
    else if (retry && attempt < opts.maxAttempts) {
      status = 'pending';
      next = new Date(finished.getTime() + backoffMs(attempt)).toISOString();
    } else status = 'failed';
    db.prepare(
      'UPDATE webhook_deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?',
    ).run(status, attempt, next, finished.toISOString(), id);
    return {
      delivery: db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id) as DeliveryRow,
      attempt: db.prepare('SELECT * FROM webhook_attempts WHERE id = ?').get(attemptId) as AttemptRow,
    };
  })();
}

// Claims (if due, pending and not paused) then makes one attempt, rescheduling or giving up.
// Returns null when the delivery was not claimed.
export async function deliverOne(db: Db, id: number, opts: DeliveryOptions): Promise<DeliveryResult | null> {
  if (!claim(db, id, opts)) return null;
  return attemptSend(db, id, opts, true);
}

// Single attempt, no rescheduling: a failure marks the delivery failed. Ignores due time, the
// paused flag and maxAttempts (a test ping works while paused). Not claimed: the caller owns the row.
export function sendDeliveryNow(db: Db, id: number, opts: DeliveryOptions): Promise<DeliveryResult | null> {
  return attemptSend(db, id, opts, false);
}
