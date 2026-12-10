import { Hono } from 'hono';
import type { Db } from '../db.js';
import { noStore } from '../http.js';
import type { RegisterFn } from './deps.js';

export function healthzRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', noStore, (c) => {
    try {
      db.prepare('SELECT 1').get();
      return c.json({ status: 'ok', db: 'ok' });
    } catch (err) {
      console.error(err);
      return c.json({ status: 'error', db: 'down' }, 503);
    }
  });

  app.get('/ping', (c) => c.text('pong'));

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/healthz', healthzRoutes(d.db));
};
