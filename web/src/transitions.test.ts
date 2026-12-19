import { describe, expect, it } from 'vitest';
import type { IncidentStatus, Severity } from './api/types';
import { availableActions, postmortemApplies } from './transitions';

const severities: Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

describe('availableActions', () => {
  it.each(severities)('triggered %s', (sev) => {
    expect(availableActions('triggered', sev)).toEqual(sev === 'SEV4' ? ['acknowledge', 'resolve'] : ['acknowledge']);
  });
  it.each(severities)('acknowledged %s can only resolve', (sev) => {
    expect(availableActions('acknowledged', sev)).toEqual(['resolve']);
  });
  it.each(severities)('resolved %s can reopen', (sev) => {
    expect(availableActions('resolved', sev)).toEqual(['reopen']);
  });
});

const statuses: IncidentStatus[] = ['triggered', 'acknowledged', 'resolved'];

describe('postmortemApplies', () => {
  const cases = statuses.flatMap((status) => severities.map((sev) => [status, sev] as const));
  it.each(cases)('%s %s', (status, sev) => {
    expect(postmortemApplies(status, sev)).toBe(status === 'resolved' && (sev === 'SEV1' || sev === 'SEV2'));
  });
});
