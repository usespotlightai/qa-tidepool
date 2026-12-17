import { Hono, type Context } from 'hono';
import type { Db } from '../db.js';
import {
  COLUMNS,
  createSchema,
  listQuerySchema,
  patchSchema,
  toApi,
  type ChannelRow,
} from '../notification-channels.js';
import { etagMatches, weakEtag } from '../etag.js';
import { corpSameOrigin, echoRequestId, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import type { SecretBox } from '../webhook-secrets.js';
import { zValidator } from '@hono/zod-validator';
import { invalidRequest, onInvalid, parseId, rejectRepeatedQuery, requireJson, validateJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

/** Logs each unknown query parameter, then answers with the uniform 400. */
const validateListQuery = zValidator('query', listQuerySchema, (result, c) => {
  if (!result.success) {
    for (const issue of result.error.issues) {
      if (issue.path[0] === 'order') {
        console.info('channels.list_rejected reason=invalid_order param=order');
        continue;
      }
      if (issue.path[0] === 'q') {
        console.info('channels.list_rejected reason=invalid_q param=q');
        continue;
      }
      if (issue.code !== 'unrecognized_keys') continue;
      for (const key of issue.keys) {
        console.info(`channels.list_rejected reason=unknown_query_param param=${JSON.stringify(key)}`);
      }
    }
  }
  return onInvalid?.(result, c);
});

/** Logs a rejected rename. The name value is never logged. */
const logRejectedName = (issues: { path: PropertyKey[] }[], c: Context) => {
  if (issues.some((i) => i.path[0] === 'name')) {
    console.info(`channels.patch_rejected reason=invalid_name team=${JSON.stringify(c.req.param('team'))}`);
  }
};

export function channelsRoutes(db: Db, now: () => Date, secrets: SecretBox): Hono {
  const app = new Hono();

  const find = (team: string, id: number): ChannelRow | undefined =>
    db.prepare(`SELECT ${COLUMNS} FROM notification_channels WHERE id = ? AND team = ?`).get(id, team) as
      | ChannelRow
      | undefined;
  const findParam = (team: string, raw: string): ChannelRow | undefined => {
    const id = parseId(raw);
    return id === undefined ? undefined : find(team, id);
  };
  const nameTaken = (team: string, name: string, excludeId?: number): boolean =>
    db
      .prepare('SELECT 1 FROM notification_channels WHERE team = ? AND LOWER(TRIM(name)) = ? AND id <> ? LIMIT 1')
      .get(team, name.trim().toLowerCase(), excludeId ?? -1) !== undefined;
  const teamExists = (team: string): boolean =>
    db.prepare('SELECT 1 FROM services WHERE owner_team = ? LIMIT 1').get(team) !== undefined;
  const notFound = (raw: string) => ({ error: `channel ${raw} not found` });
  const log = (event: string, row: ChannelRow) =>
    console.log(JSON.stringify({ event, id: row.id, team: row.team, kind: row.kind }));

  app.post('/:team/channels', (c, next) => requireJson(c) ?? next(), validateJson(createSchema), (c) => {
    const team = c.req.param('team');
    const body = c.get('body');
    if (!teamExists(team)) {
      return c.json({ error: `team ${team} not found` }, 404);
    }
    // Unnamed channels are the default, so empty names are exempt. Checked before secrets.encrypt so a duplicate is 409, not 503.
    if (body.name.trim() !== '' && nameTaken(team, body.name)) {
      console.log(JSON.stringify({ event: 'channel.name_conflict', team }));
      return c.json({ error: 'channel name already in use' }, 409);
    }
    const stored = body.kind === 'slack' ? secrets.encrypt(body.webhook_url) : null;
    const ts = now().toISOString();
    const info = db
      .prepare(
        'INSERT INTO notification_channels (team, kind, name, address, webhook_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(team, body.kind, body.name, body.kind === 'email' ? body.address : null, stored, ts, ts);
    const row = find(team, Number(info.lastInsertRowid)) as ChannelRow;
    log('channel.created', row);
    c.header('Location', `/teams/${encodeURIComponent(team)}/channels/${row.id}`);
    return c.json(toApi(row), 201);
  });

  app.get('/:team/channels', noSniff, referrerPolicy, noStore, corpSameOrigin, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('channels.list_rejected'), validateListQuery, (c) => {
    const startedAt = performance.now();
    const { kind, since, limit, offset, order, q } = c.req.valid('query');
    const team = c.req.param('team');
    if (!teamExists(team)) {
      console.info(`channels.list_rejected reason=unknown_team team=${JSON.stringify(team)}`);
      return c.json({ error: `team ${team} not found` }, 404);
    }
    const params: (string | number)[] = [team];
    if (kind !== undefined) params.push(kind);
    // created_at is stored as UTC ISO, so normalise the bound before comparing as strings.
    const sinceIso = since === undefined ? undefined : new Date(since).toISOString();
    if (sinceIso !== undefined) params.push(sinceIso);
    if (q !== undefined) params.push(q);
    // instr(LOWER()) rather than LIKE keeps % and _ literal.
    const where = `team = ?${kind === undefined ? '' : ' AND kind = ?'}${sinceIso === undefined ? '' : ' AND created_at >= ?'}${q === undefined ? '' : ' AND instr(LOWER(name), LOWER(?)) > 0'}`;
    // X-Total-Count: the matches before limit and offset, so taken before their params are added.
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM notification_channels WHERE ${where}`).get(...params) as { n: number }).n;
    // SQLite needs LIMIT before OFFSET; -1 means no limit.
    const paged = offset !== undefined && offset > 0;
    if (limit !== undefined || paged) params.push(limit ?? -1);
    if (paged) params.push(offset);
    const orderBy = order === 'asc' ? 'created_at ASC, id ASC' : order === 'desc' ? 'created_at DESC, id DESC' : 'id';
    const rows = db
      .prepare(
        `SELECT ${COLUMNS} FROM notification_channels WHERE ${where} ORDER BY ${orderBy}${limit === undefined && !paged ? '' : ' LIMIT ?'}${paged ? ' OFFSET ?' : ''}`,
      )
      .all(...params) as ChannelRow[];
    console.info(
      `channels.list team=${team} limit=${limit ?? ''} kind=${kind ?? ''} since=${sinceIso ?? '-'} offset=${offset ?? ''} order=${order ?? ''} q_len=${q?.length ?? '-'} count=${rows.length} total=${total} ms=${Math.round(performance.now() - startedAt)}`,
    );
    const body = JSON.stringify(rows.map(toApi));
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.info(`channels.not_modified team=${team} returned=${rows.length} total=${total}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  app.get('/:team/channels/:channelId', noSniff, noStore, (c) => {
    const row = findParam(c.req.param('team'), c.req.param('channelId'));
    return row ? c.json(toApi(row)) : c.json(notFound(c.req.param('channelId')), 404);
  });

  app.patch('/:team/channels/:channelId', validateJson(patchSchema, logRejectedName), (c) => {
    const row = findParam(c.req.param('team'), c.req.param('channelId'));
    if (!row) return c.json(notFound(c.req.param('channelId')), 404);
    const body = c.get('body');
    if (row.kind === 'email' && body.webhook_url !== undefined) {
      return invalidRequest(c, [{ code: 'custom', path: ['webhook_url'], message: 'only valid for slack channels' }]);
    }
    if (row.kind === 'slack' && body.address !== undefined) {
      return invalidRequest(c, [{ code: 'custom', path: ['address'], message: 'only valid for email channels' }]);
    }
    // Checked before secrets.encrypt so a duplicate is 409, not 503.
    if (body.name !== undefined && body.name.trim() !== '' && nameTaken(row.team, body.name, row.id)) {
      console.log(JSON.stringify({ event: 'channel.name_conflict', team: row.team, op: 'rename' }));
      return c.json({ error: 'channel name already in use' }, 409);
    }
    const webhookUrl = body.webhook_url !== undefined ? secrets.encrypt(body.webhook_url) : row.webhook_url;
    db.prepare(
      'UPDATE notification_channels SET name = ?, address = ?, webhook_url = ?, updated_at = ? WHERE id = ?',
    ).run(body.name ?? row.name, body.address ?? row.address, webhookUrl, now().toISOString(), row.id);
    const updated = find(row.team, row.id) as ChannelRow;
    log('channel.updated', updated);
    return c.json(toApi(updated));
  });

  app.delete('/:team/channels/:channelId', (c) => {
    const row = findParam(c.req.param('team'), c.req.param('channelId'));
    if (!row) return c.json(notFound(c.req.param('channelId')), 404);
    db.prepare('DELETE FROM notification_channels WHERE id = ?').run(row.id);
    log('channel.deleted', row);
    return c.body(null, 204);
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/teams', channelsRoutes(d.db, d.now, d.secrets));
};
