import { describe, expect, it } from 'vitest';
import { deriveServiceStatus } from '../src/domain/public-status.js';

const w = { title: 'x' };
describe('deriveServiceStatus', () => {
  it.each([
    [w, ['SEV1'], 'maintenance'],
    [w, [], 'maintenance'],
    [null, ['SEV1', 'SEV2'], 'outage'],
    [null, ['SEV1', 'SEV4'], 'outage'],
    [null, ['SEV2'], 'degraded'],
    [null, ['SEV3'], 'degraded'],
    [undefined, ['SEV4', 'SEV3'], 'degraded'],
    [null, ['SEV4'], 'operational'],
    [null, [], 'operational'],
  ])('window %j severities %j -> %s', (activeWindow, openSeverities, expected) => {
    expect(deriveServiceStatus({ activeWindow, openSeverities })).toBe(expected);
  });
});
