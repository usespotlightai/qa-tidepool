// Returns the API package version for health dashboards.
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { z } from 'zod';

const pkg = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')));

export function versionRoutes(): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json({ version: pkg.version }));
  return app;
}
