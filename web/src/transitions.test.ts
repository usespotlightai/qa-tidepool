import { describe, expect, it } from 'vitest';
import type { Severity } from './api/types';
import { availableActions } from './transitions';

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
