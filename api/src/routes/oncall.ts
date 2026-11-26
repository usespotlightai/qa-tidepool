import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { currentOnCall, isValidIsoDate, type Rotation } from '../domain/oncall.js';

type OncallRow = { person: string; rotation_start: string };

const rotationSchema = z.object({
  people: z.array(z.string().trim().min(1)).min(1),
  rotation_start: z.string().refine(isValidIsoDate, { message: 'must be a valid YYYY-MM-DD date' }),
});

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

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

  app.post('/:team/rotation', zValidator('json', rotationSchema, onInvalid), (c) => {
    const team = c.req.param('team');
    const { people, rotation_start } = c.req.valid('json');
    replace(team, people, rotation_start);
    return c.json({ team, people, rotation_start });
  });

  // Current on-call for every team; teams whose rotation has not started are omitted.
  app.get('/', (c) => {
    const at = now();
    const result = [...loadAllRotations(db)].flatMap(([team, rotation]) => {
      const onCall = currentOnCall(rotation, at);
      return onCall ? [{ team, ...onCall }] : [];
    });
    return c.json(result);
  });

  app.get('/:team', (c) => {
    const team = c.req.param('team');
    const rotation = loadRotation(db, team);
    if (!rotation) return c.json({ error: 'no rotation for team' }, 404);
    const onCall = currentOnCall(rotation, now());
    if (!onCall) return c.json({ error: 'rotation has not started' }, 404);
    return c.json({ team, ...onCall });
  });

  return app;
}
