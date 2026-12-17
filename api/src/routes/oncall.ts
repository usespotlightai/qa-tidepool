import { Hono } from 'hono';
import { z } from 'zod';
import { validateJson, validateQuery, invalidRequest, rejectRepeatedQuery } from '../validation.js';
import type { Db } from '../db.js';
import { currentOnCall, nextOnCall, isValidIsoDate, upcomingHandovers, type Rotation } from '../domain/oncall.js';
import type { RegisterFn } from './deps.js';
import { noSniff, noStore } from '../http.js';
import { etagMatches, weakEtag } from '../etag.js';

type OncallRow = { person: string; rotation_start: string };

const rotationSchema = z.object({
  people: z
    .array(z.string().trim().min(1).max(100, 'must be at most 100 characters'))
    .min(1)
    .max(50)
    .refine((ps) => new Set(ps.map((p) => p.toLowerCase())).size === ps.length, { message: 'duplicate person' }),
  rotation_start: z.string().refine(isValidIsoDate, { message: 'must be a valid YYYY-MM-DD date' }),
});

const scheduleCountSchema = z
  .string()
  .regex(/^\d+$/, 'count must be between 1 and 12')
  .transform(Number)
  .pipe(z.number().int().min(1).max(12, 'count must be between 1 and 12'));

const scheduleQuery = z.object({
  count: scheduleCountSchema.optional(),
  from: z.string().refine(isValidIsoDate, 'from must be a valid YYYY-MM-DD date').optional(),
});

export function loadRotation(db: Db, team: string): Rotation | undefined {
  const rows = db
    .prepare('SELECT person, rotation_start FROM oncall_rotations WHERE team = ? ORDER BY position')
    .all(team) as OncallRow[];
  const first = rows[0];
  if (!first) return undefined;
  return { people: rows.map((r) => r.person), rotation_start: first.rotation_start };
}

export function loadAllRotations(db: Db): Map<string, Rotation> {
  const rows = db
    .prepare(
      'SELECT team, person, rotation_start FROM oncall_rotations ORDER BY team, position',
    )
    .all() as (OncallRow & { team: string })[];
  const out = new Map<string, Rotation>();
  for (const r of rows) {
    const rot = out.get(r.team);
    if (rot) rot.people.push(r.person);
    else out.set(r.team, { people: [r.person], rotation_start: r.rotation_start });
  }
  return out;
}

export function oncallRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const replace = db.transaction((team: string, people: string[], start: string) => {
    db.prepare('DELETE FROM oncall_rotations WHERE team = ?').run(team);
    const insert = db.prepare(
      'INSERT INTO oncall_rotations (team, person, position, rotation_start) VALUES (?, ?, ?, ?)',
    );
    people.forEach((person, i) => insert.run(team, person, i, start));
  });

  app.post('/:team/rotation', validateJson(rotationSchema), (c) => {
    const team = c.req.param('team');
    const { people, rotation_start } = c.get('body');
    if (db.prepare('SELECT 1 FROM services WHERE owner_team = ? LIMIT 1').get(team) === undefined) {
      console.log(JSON.stringify({ event: 'oncall.rotation_unknown_team', team }));
      return c.json({ error: `team ${team} not found` }, 404);
    }
    replace(team, people, rotation_start);
    console.log(JSON.stringify({ event: 'oncall.rotation_saved', team, people: people.length }));
    return c.json({ team, people, rotation_start });
  });

  app.delete('/:team/rotation', (c) => {
    const team = c.req.param('team');
    const { changes } = db.prepare('DELETE FROM oncall_rotations WHERE team = ?').run(team);
    if (changes === 0) return c.json({ error: `no rotation for team: ${team}` }, 404);
    console.info(`oncall.rotation.delete team=${team} people=${changes}`);
    return c.body(null, 204);
  });

  // Current on-call for every team; teams whose rotation has not started are omitted.
  app.get('/', noStore, noSniff, (c) => {
    const at = now();
    const result = [...loadAllRotations(db)].flatMap(([team, rotation]) => {
      const onCall = currentOnCall(rotation, at);
      return onCall ? [{ team, ...onCall }] : [];
    });
    const body = JSON.stringify(result);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.info(`oncall.not_modified returned=${result.length}`);
      return c.body(null, 304, { ETag: etag });
    }
    console.log(`oncall.listed count=${result.length}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  app.get('/:team/next', noStore, noSniff, (c) => {
    const team = c.req.param('team');
    const rotation = loadRotation(db, team);
    if (!rotation) return c.json({ error: `no rotation for team: ${team}` }, 404);
    const next = nextOnCall(rotation, now());
    if (!next) return c.json({ error: 'rotation has not started' }, 404);
    return c.json({ team, ...next });
  });

  app.get(
    '/:team/schedule',
    noStore,
    noSniff,
    rejectRepeatedQuery('oncall.schedule_rejected'),
    validateQuery(scheduleQuery),
    (c) => {
      const team = c.req.param('team');
      const rotation = loadRotation(db, team);
      if (!rotation) return c.json({ error: `no rotation for team: ${team}` }, 404);
      const { count = 4, from } = c.req.valid('query');
      const at = from ? new Date(`${from}T00:00:00Z`) : now();
      const handovers = upcomingHandovers(rotation, at, count);
      console.info(`oncall.schedule team=${team} count=${count} from=${from ?? 'none'}`);
      return c.json(handovers);
    },
  );

  app.get('/:team', noStore, noSniff, (c) => {
    const team = c.req.param('team');
    const rotation = loadRotation(db, team);
    if (!rotation) return c.json({ error: `no rotation for team: ${team}` }, 404);
    const onCall = currentOnCall(rotation, now());
    if (!onCall) return c.json({ error: 'rotation has not started' }, 404);
    return c.json({ team, ...onCall });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/oncall', oncallRoutes(d.db, d.now));
};
