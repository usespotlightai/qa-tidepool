import { Hono } from 'hono';
import type { Db } from '../db.js';
import type { RegisterFn } from './deps.js';

const STARTED = Date.now();

export function healthzRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    try {
      db.prepare('SELECT 1').get();
      return c.json({ status: 'ok', db: 'ok', uptime_seconds: Math.floor((Date.now() - STARTED) / 1000) });
    } catch (err) {
      console.error(err);
      return c.json({ status: 'error', db: 'down', error: String(err) }, 503);
    }
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/healthz', healthzRoutes(d.db));
};
