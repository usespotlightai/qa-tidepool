import type { IncidentStatus } from './types.js';

export type Person = { name: string; email: string; phone?: string | null };

export type EscalationInput = {
  people: Person[];
  responder: string | null;
  escalationsSoFar: number;
  lastEscalationAt: string | null;
  createdAt: string;
  timeoutMinutes: number;
  status: IncidentStatus;
};

// Returns the person to escalate to, or null when the incident is not due (or must not escalate).
export function nextEscalation(input: EscalationInput, now: Date): Person | null {
  const { people, responder, escalationsSoFar, lastEscalationAt, createdAt, timeoutMinutes, status } =
    input;
  if (status !== 'triggered') return null;
  if (people.length < 2 || escalationsSoFar >= people.length - 1) return null;
  if (responder === null) return null;
  const lower = responder.toLowerCase();
  const idx = people.findIndex((p) => p.name.toLowerCase() === lower);
  if (idx < 0) return null;
  const clockStart = Date.parse(lastEscalationAt ?? createdAt);
  if (now.getTime() < clockStart + timeoutMinutes * 60_000) return null;
  return people[(idx + 1) % people.length] as Person;
}

export function minutes(n: number): string {
  return n === 1 ? 'minute' : 'minutes';
}
