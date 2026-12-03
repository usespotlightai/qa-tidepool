import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { seedHistory } from '../scripts/seed-history.js';

const golden = join(import.meta.dirname, 'fixtures', 'public-uptime-seeded.json');
const NOW = new Date('2026-06-30T12:00:00.000Z');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('GET /public/uptime on a seeded history', () => {
  it('matches the pinned output byte for byte', async () => {
    const db = openDb(':memory:');
    seedHistory(db, { services: 5, incidents: 300, seed: 7, now: NOW });
    const app = createApp(db, { now: () => NOW });
    const text = await (await app.request('/public/uptime')).text();
    if (process.env.UPDATE_GOLDEN) writeFileSync(golden, text);
    expect(text).toBe(readFileSync(golden, 'utf8'));
    // Guard against a degenerate pin: the history must actually produce downtime.
    const body = JSON.parse(text) as { services: { days: { uptime_percent: number }[] }[] };
    expect(body.services.flatMap((s) => s.days).some((d) => d.uptime_percent < 100)).toBe(true);
  });
});
