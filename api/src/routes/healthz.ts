import { Hono } from 'hono';
import type { Db } from '../db.js';

const started = Date.now();

export function healthzRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    try {
      db.prepare('SELECT 1').get();
      return c.json({ status: 'ok', db: 'ok', uptime: Date.now() - started });
    } catch (err) {
      console.error(err);
      return c.json({ status: 'error', db: 'down' }, 503);
    }
  });

  return app;
}
