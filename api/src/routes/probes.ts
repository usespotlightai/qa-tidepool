import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { Db } from '../db.js';
import { timestamp } from '../domain/timestamp.js';
import { noSniff, noStore } from '../http.js';
import { invalidRequest, rejectRepeatedQuery, validateJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_LATENCY_MS = 600_000;

const resultSchema = z.object({
  probe: z.string().trim().min(1).max(100),
  service_id: z.number().int().positive(),
  url: z.string().url().max(2000, 'url must be at most 2000 characters'),
  ok: z.boolean(),
  status_code: z.number().int().min(100).max(599).nullable(),
  latency_ms: z.number().int().min(0),
  error: z.string().max(500).nullable(),
  checked_at: z.string().datetime(),
});

const listQuerySchema = z.object({
  service_id: z.coerce.number().int().positive().optional(),
  ok: z.enum(['true', 'false']).optional(),
  probe: z.string().min(1).optional(),
  // Inclusive, ISO-8601 with an offset (encode `+` as %2B in a query string).
  since: timestamp('since').optional(),
});

const batchSchema = z.object({ results: z.array(resultSchema).min(1).max(100) });

type ProbeRow = {
  probe: string;
  service_id: number;
  url: string;
  ok: number;
  status_code: number | null;
  latency_ms: number;
  error: string | null;
  checked_at: string;
  received_at: string;
};

/** Latest result per (probe, service_id), by checked_at then id. */
export function latestProbeResults(db: Db, serviceId?: number): ProbeRow[] {
  return db
    .prepare(
      `SELECT probe, service_id, url, ok, status_code, latency_ms, error, checked_at, received_at
           FROM probe_results r
          WHERE ${serviceId === undefined ? '1 = 1' : 'r.service_id = ?'}
            AND id = (SELECT id FROM probe_results r2
                       WHERE r2.probe = r.probe AND r2.service_id = r.service_id
                       ORDER BY r2.checked_at DESC, r2.id DESC LIMIT 1)
          ORDER BY service_id, probe`,
    )
    .all(...(serviceId === undefined ? [] : [serviceId])) as ProbeRow[];
}

export function probesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.post('/results', validateJson(batchSchema, (issues) => {
    console.info('probe results rejected', {
      reason: 'invalid request',
      paths: issues.map((i) => i.path.join('.')),
    });
  }), (c) => {
    const { results } = c.get('body');
    const received = now();
    const limit = received.getTime() + MAX_FUTURE_SKEW_MS;

    const latencyIssues = results.flatMap((r, i) =>
      r.latency_ms > MAX_LATENCY_MS
        ? [
            {
              path: ['results', i, 'latency_ms'],
              message: `latency_ms must be at most 600000 (probe ${r.probe}, service ${r.service_id})`,
            },
          ]
        : [],
    );

    const futureIssues = results.flatMap((r, i) =>
      Date.parse(r.checked_at) > limit
        ? [
            {
              path: ['results', i, 'checked_at'],
              message: `checked_at is more than 5 minutes in the future (probe ${r.probe}, service ${r.service_id})`,
            },
          ]
        : [],
    );

    const allIssues = [...latencyIssues, ...futureIssues];

    if (allIssues.length > 0) {
      if (latencyIssues.length > 0) {
        console.info('probe results rejected', {
          reason: 'latency_ms_too_large',
          count: latencyIssues.length,
          probes: [...new Set(results.flatMap((r, i) => (latencyIssues.some((x) => x.path[1] === i) ? r.probe : [])))],
        });
      }
      if (futureIssues.length > 0) {
        console.info('probe results rejected', {
          reason: 'checked_at_future',
          count: futureIssues.length,
          probes: [...new Set(results.flatMap((r, i) => (futureIssues.some((x) => x.path[1] === i) ? r.probe : [])))],
        });
      }
      return invalidRequest(c, allIssues);
    }

    const ids = [...new Set(results.map((r) => r.service_id))].sort((a, b) => a - b);
    const exists = db.prepare('SELECT 1 FROM services WHERE id = ?');
    const missing = ids.find((id) => !exists.get(id));
    if (missing !== undefined) {
      console.info('probe results rejected', { reason: 'service_not_found', service_id: missing, count: results.length });
      return c.json({ error: `service ${missing} not found` }, 404);
    }

    const insert = db.prepare(
      `INSERT INTO probe_results
         (probe, service_id, url, ok, status_code, latency_ms, error, checked_at, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const purge = db.prepare('DELETE FROM probe_results WHERE received_at < ?');
    db.transaction(() => {
      for (const r of results) {
        insert.run(
          r.probe,
          r.service_id,
          r.url,
          r.ok ? 1 : 0,
          r.status_code,
          r.latency_ms,
          r.error,
          r.checked_at,
          received.toISOString(),
        );
      }
      purge.run(new Date(received.getTime() - RETENTION_MS).toISOString());
    })();
    console.info('probe results accepted', {
      count: results.length,
      probes: [...new Set(results.map((r) => r.probe))],
    });
    return c.json({ accepted: results.length }, 201);
  });

  app.get('/', noStore, noSniff, rejectRepeatedQuery('probes.list_rejected'), zValidator('query', listQuerySchema, (result, c) => {
    if (result.success) return undefined;
    console.info(`probes.list_rejected reason=invalid_query paths=${JSON.stringify(result.error.issues.map((i) => i.path.join('.')))}`);
    return invalidRequest(c, result.error.issues);
  }), (c) => {
    const q = c.req.valid('query');
    const latest = latestProbeResults(db, q.service_id);
    const byOk = q.ok === undefined ? latest : latest.filter((r) => r.ok === (q.ok === 'true' ? 1 : 0));
    const sinceMs = q.since === undefined ? undefined : Date.parse(q.since);
    const byProbe = q.probe === undefined ? byOk : byOk.filter((r) => r.probe === q.probe);
    const rows = sinceMs === undefined ? byProbe : byProbe.filter((r) => Date.parse(r.checked_at) >= sinceMs);
    console.log(`probes.listed service_id=${q.service_id ?? '-'} ok=${q.ok ?? '-'} probe=${q.probe ?? '-'} since=${sinceMs === undefined ? '-' : new Date(sinceMs).toISOString()} count=${rows.length}`);
    const body = rows.map((r) => ({ ...r, ok: r.ok === 1, last_checked_at: r.checked_at ?? null }));
    return c.json(body, 200, { 'X-Total-Count': String(rows.length) });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/probes', probesRoutes(d.db, d.now));
};
