import { Hono } from 'hono';
import type { Db } from '../db.js';
import { loadTagCounts } from '../incident-tags.js';
import { echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import type { RegisterFn } from './deps.js';

export function tagsRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', noStore, noSniff, frameDeny, referrerPolicy, varyAcceptEncoding, echoRequestId, (c) =>
    c.json(loadTagCounts(db)),
  );

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/tags', tagsRoutes(d.db));
};
