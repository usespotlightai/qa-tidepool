import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('GET /version', () => {
  it('returns the package version', async () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/version');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: pkg.version });
  });
});
