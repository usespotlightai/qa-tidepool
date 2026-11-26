import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDb } from './db.js';

const db = openDb(process.env.DB_PATH ?? 'tidepool.sqlite');
const port = Number(process.env.PORT ?? 3000);

serve({ fetch: createApp(db).fetch, port }, (info) => {
  console.log(`tidepool api listening on :${info.port}`);
});
