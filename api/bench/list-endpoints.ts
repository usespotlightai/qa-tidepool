// Offline benchmark for list/report endpoints. Run: npm run bench
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const SERVICES = 200;
const INCIDENTS = 5000;
const WARMUP = 5;
const RUNS = 30;
const NOW = new Date('2026-06-30T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const db = openDb(':memory:');
const stamp = NOW.toISOString();
const severities = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const statuses = ['triggered', 'acknowledged', 'resolved'];

db.transaction(() => {
  const addService = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  for (let i = 0; i < SERVICES; i++) addService.run(`service-${i}`, `team-${i % 10}`);
  const addIncident = db.prepare(
    `INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < INCIDENTS; i++) {
    const status = statuses[i % 3] as string;
    const created = NOW.getTime() - ((i * 7919) % (25 * 24 * 60)) * 60 * 1000;
    const ack = status === 'triggered' ? null : new Date(created + (5 + (i % 30)) * 60 * 1000).toISOString();
    const res = status === 'resolved' ? new Date(created + (60 + (i % 240)) * 60 * 1000).toISOString() : null;
    addIncident.run(
      (i % SERVICES) + 1,
      `incident ${i}`,
      severities[i % 4],
      status,
      new Date(created).toISOString(),
      ack,
      res,
    );
  }
  const addRotation = db.prepare(
    'INSERT INTO oncall_rotations (team, person, position, rotation_start) VALUES (?, ?, ?, ?)',
  );
  for (let t = 0; t < 10; t++) {
    for (let p = 0; p < 4; p++) addRotation.run(`team-${t}`, `person-${t}-${p}`, p, '2026-06-01');
  }
  const addHook = db.prepare(
    `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 20; i++) {
    addHook.run(`https://example.test/hook-${i}`, 'secret', '["incident.created"]', i % 2 ? i + 1 : null, stamp, stamp);
  }
})();

const stubFetch = (async () => new Response('ok')) as typeof fetch;
const app = createApp(db, { now: () => NOW, webhookFetch: stubFetch });

const from = encodeURIComponent(new Date(NOW.getTime() - 30 * DAY_MS).toISOString());
const to = encodeURIComponent(NOW.toISOString());
const range = `from=${from}&to=${to}`;
const paths = [
  '/services',
  '/incidents',
  '/public/status',
  '/public/uptime',
  '/public/incidents',
  `/metrics?${range}`,
  `/reports/response-times?${range}`,
  `/reports/volume?${range}`,
  '/oncall',
  '/webhooks',
];

async function time(path: string): Promise<number> {
  const start = performance.now();
  const res = await app.request(path);
  await res.arrayBuffer();
  const ms = performance.now() - start;
  if (res.status !== 200) throw new Error(`${path} returned ${res.status}`);
  return ms;
}

const rows: { endpoint: string; median_ms: string; min_ms: string; max_ms: string }[] = [];
for (const path of paths) {
  for (let i = 0; i < WARMUP; i++) await time(path);
  const samples: number[] = [];
  for (let i = 0; i < RUNS; i++) samples.push(await time(path));
  samples.sort((a, b) => a - b);
  const median = ((samples[(RUNS >> 1) - 1] as number) + (samples[RUNS >> 1] as number)) / 2;
  rows.push({
    endpoint: path.split('?')[0] as string,
    median_ms: median.toFixed(2),
    min_ms: (samples[0] as number).toFixed(2),
    max_ms: (samples[RUNS - 1] as number).toFixed(2),
  });
}
console.log(`${SERVICES} services, ${INCIDENTS} incidents; median of ${RUNS} runs after ${WARMUP} warmup`);
console.table(rows);
