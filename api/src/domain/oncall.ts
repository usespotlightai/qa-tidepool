export type Rotation = { people: string[]; rotation_start: string };
export type OnCall = { person: string; week_start: string; week_end: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

// Weekly rotation in UTC, weeks anchored at rotation_start; week_end is exclusive.
// Returns null when the rotation is empty or has not started at `now`.
export function currentOnCall(rotation: Rotation, now: Date): OnCall | null {
  const { people, rotation_start } = rotation;
  if (people.length === 0) return null;
  const startMs = new Date(`${rotation_start}T00:00:00Z`).getTime();
  const week = Math.floor((now.getTime() - startMs) / WEEK_MS);
  if (week < 0) return null;
  return {
    person: people[week % people.length] as string,
    week_start: day(startMs + week * WEEK_MS),
    week_end: day(startMs + (week + 1) * WEEK_MS),
  };
}

// The shift after the current one; wraps to the first person after the last.
// Returns null when the rotation is empty or has not started at `now`.
export function nextOnCall(rotation: Rotation, now: Date): OnCall | null {
  const current = currentOnCall(rotation, now);
  if (!current) return null;
  const { people } = rotation;
  const startMs = new Date(`${current.week_end}T00:00:00Z`).getTime();
  const week = Math.round((startMs - new Date(`${rotation.rotation_start}T00:00:00Z`).getTime()) / WEEK_MS);
  return {
    person: people[week % people.length] as string,
    week_start: current.week_end,
    week_end: day(startMs + WEEK_MS),
  };
}
