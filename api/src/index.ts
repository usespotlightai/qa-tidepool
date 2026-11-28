import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { positiveInt } from './rate-limit.js';

const db = openDb(process.env.DB_PATH ?? 'tidepool.sqlite');
const port = Number(process.env.PORT ?? 3000);

const rateLimit = {
  max: positiveInt(process.env.RATE_LIMIT_MAX, 100),
  windowMs: positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000),
};

serve({ fetch: createApp(db, { rateLimit }).fetch, port }, (info) => {
  console.log(`tidepool api listening on :${info.port}`);
});
