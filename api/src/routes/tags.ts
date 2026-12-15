import { Hono } from 'hono';
import type { Db } from '../db.js';
import { loadTagCounts } from '../incident-tags.js';
import { echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { rejectRepeatedQuery } from '../validation.js';
import { etagMatches, weakEtag } from '../etag.js';
import type { RegisterFn } from './deps.js';

export function tagsRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', noStore, noSniff, frameDeny, referrerPolicy, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('tags.list_rejected'), (c) => {
    const rows = loadTagCounts(db, c.req.query('q'));
    const q = c.req.query('q');
    const body = JSON.stringify(rows);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`tags.not_modified count=${rows.length} q_len=${q?.length ?? '-'}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(rows.length) });
    }
    console.log(`tags.listed count=${rows.length} q_len=${q?.length ?? '-'}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(rows.length) });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/tags', tagsRoutes(d.db));
};
