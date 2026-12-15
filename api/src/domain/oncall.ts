export type Rotation = { people: string[]; rotation_start: string };
export type OnCall = { person: string; week_start: string; week_end: string };
export type Handover = { person: string; starts_at: string; ends_at: string };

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

// Returns the next N upcoming handovers. The first entry is the shift after the current one.
// Includes handovers beginning at rotation_start if the rotation has not yet started.
// Returns an empty array when the rotation is empty.
export function upcomingHandovers(rotation: Rotation, now: Date, count: number): Handover[] {
  const { people, rotation_start } = rotation;
  if (people.length === 0) return [];
  const startMs = new Date(`${rotation_start}T00:00:00Z`).getTime();
  const nowMs = now.getTime();
  const firstWeek = Math.max(0, Math.floor((nowMs - startMs) / WEEK_MS) + 1);
  const result: Handover[] = [];
  for (let i = 0; i < count; i++) {
    const week = firstWeek + i;
    const person = people[week % people.length] as string;
    const starts_at = new Date(startMs + week * WEEK_MS).toISOString();
    const ends_at = new Date(startMs + (week + 1) * WEEK_MS).toISOString();
    result.push({ person, starts_at, ends_at });
  }
  return result;
}
