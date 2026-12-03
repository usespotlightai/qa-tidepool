import { describe, expect, it } from 'vitest';
import { minutes, nextEscalation, type EscalationInput } from '../src/domain/escalation.js';

const people = [
  { name: 'Ann', email: 'ann@x.io' },
  { name: 'Bob', email: 'bob@x.io' },
  { name: 'Cy', email: 'cy@x.io' },
];
const T0 = '2026-01-07T12:00:00.000Z';
const at = (min: number): Date => new Date(Date.parse(T0) + min * 60_000);
const base: EscalationInput = {
  people,
  responder: 'Ann',
  escalationsSoFar: 0,
  lastEscalationAt: null,
  createdAt: T0,
  timeoutMinutes: 15,
  status: 'triggered',
};

describe('nextEscalation', () => {
  it('is not due before the timeout and due exactly at it', () => {
    expect(nextEscalation(base, at(14))).toBeNull();
    expect(nextEscalation(base, at(15))).toEqual(people[1]);
  });
  it('respects the per-service timeout', () => {
    expect(nextEscalation({ ...base, timeoutMinutes: 60 }, at(15))).toBeNull();
    expect(nextEscalation({ ...base, timeoutMinutes: 60 }, at(60))).toEqual(people[1]);
  });
  it('starts the clock at the last escalation', () => {
    const i = { ...base, responder: 'Bob', escalationsSoFar: 1, lastEscalationAt: at(15).toISOString() };
    expect(nextEscalation(i, at(29))).toBeNull();
    expect(nextEscalation(i, at(30))).toEqual(people[2]);
  });
  it('wraps around the list', () => {
    expect(nextEscalation({ ...base, responder: 'Cy' }, at(15))).toEqual(people[0]);
  });
  it('matches the responder case-insensitively', () => {
    expect(nextEscalation({ ...base, responder: 'aNN' }, at(15))).toEqual(people[1]);
  });
  it('does nothing for a single-person rotation', () => {
    expect(nextEscalation({ ...base, people: [people[0]!] }, at(100))).toBeNull();
  });
  it('stops once every person has been tried', () => {
    expect(nextEscalation({ ...base, responder: 'Cy', escalationsSoFar: 2 }, at(100))).toBeNull();
  });
  it('does not escalate a null or out-of-rotation responder', () => {
    expect(nextEscalation({ ...base, responder: null }, at(100))).toBeNull();
    expect(nextEscalation({ ...base, responder: 'Zed' }, at(100))).toBeNull();
  });
  it('never escalates acknowledged or resolved incidents', () => {
    expect(nextEscalation({ ...base, status: 'acknowledged' }, at(100))).toBeNull();
    expect(nextEscalation({ ...base, status: 'resolved' }, at(100))).toBeNull();
  });
});

describe('minutes', () => {
  it('is singular only for 1', () => {
    expect(minutes(0)).toBe('minutes');
    expect(minutes(1)).toBe('minute');
    expect(minutes(15)).toBe('minutes');
  });
});
