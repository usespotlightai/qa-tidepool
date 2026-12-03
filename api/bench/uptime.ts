// Offline benchmark for GET /public/uptime on a large seeded history. Run: npm run bench:uptime
// Reports timing only; it asserts nothing and is not part of `npm test`.
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedHistory } from '../scripts/seed-history.js';

const SERVICES = 50;
const INCIDENTS = 50_000;
const WARMUP = 2;
const RUNS = 10;
const NOW = new Date('2026-06-30T12:00:00.000Z');

const db = openDb(':memory:');
seedHistory(db, { services: SERVICES, incidents: INCIDENTS, seed: 1, now: NOW });
const app = createApp(db, { now: () => NOW });
const log = console.log;
console.log = () => {}; // silence the route's log line while timing

async function time(): Promise<number> {
  const start = performance.now();
  const res = await app.request('/public/uptime');
  await res.arrayBuffer();
  const ms = performance.now() - start;
  if (res.status !== 200) throw new Error(`/public/uptime returned ${res.status}`);
  return ms;
}

for (let i = 0; i < WARMUP; i++) await time();
const samples: number[] = [];
for (let i = 0; i < RUNS; i++) samples.push(await time());
samples.sort((a, b) => a - b);
const median = ((samples[(RUNS >> 1) - 1] as number) + (samples[RUNS >> 1] as number)) / 2;
console.log = log;
console.log(`${SERVICES} services, ${INCIDENTS} incidents; median of ${RUNS} runs after ${WARMUP} warmup`);
console.table([
  {
    endpoint: '/public/uptime',
    median_ms: median.toFixed(2),
    min_ms: (samples[0] as number).toFixed(2),
    max_ms: (samples[RUNS - 1] as number).toFixed(2),
  },
]);
