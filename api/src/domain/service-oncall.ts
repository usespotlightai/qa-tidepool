export type ServiceRotation = {
  people: { name: string; email: string; phone?: string | null }[];
  handover_weekday: number;
  start_date: string;
};
export type ServiceOnCall = {
  person: { name: string; email: string; phone?: string | null };
  shift_start: string;
  shift_end: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

// Weekly rotation in UTC, handing over at 00:00 UTC on handover_weekday (0 = Sunday).
// The first shift starts on the latest handover weekday on or before start_date.
// shift_end is exclusive. Returns null when the rotation is empty or has not started at `now`.
export function currentServiceOnCall(rotation: ServiceRotation, now: Date): ServiceOnCall | null {
  const { people, handover_weekday, start_date } = rotation;
  if (people.length === 0) return null;
  const startMs = new Date(`${start_date}T00:00:00Z`).getTime();
  const back = (new Date(startMs).getUTCDay() - handover_weekday + 7) % 7;
  const firstMs = startMs - back * DAY_MS;
  const week = Math.floor((now.getTime() - firstMs) / WEEK_MS);
  if (week < 0) return null;
  return {
    person: people[week % people.length] as { name: string; email: string; phone?: string | null },
    shift_start: day(firstMs + week * WEEK_MS),
    shift_end: day(firstMs + (week + 1) * WEEK_MS),
  };
}
