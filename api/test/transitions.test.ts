import { describe, expect, it } from 'vitest';
import { nextStatus } from '../src/domain/transitions.js';
import type { Severity } from '../src/domain/types.js';

const severities: Severity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

describe('nextStatus', () => {
  it.each(severities)('acknowledge: only from triggered (%s)', (sev) => {
    expect(nextStatus('triggered', sev, 'acknowledge')).toEqual({ ok: true, next: 'acknowledged' });
    expect(nextStatus('acknowledged', sev, 'acknowledge').ok).toBe(false);
    expect(nextStatus('resolved', sev, 'acknowledge').ok).toBe(false);
  });

  it.each(severities)('resolve (%s)', (sev) => {
    expect(nextStatus('acknowledged', sev, 'resolve')).toEqual({ ok: true, next: 'resolved' });
    expect(nextStatus('resolved', sev, 'resolve').ok).toBe(false);
    expect(nextStatus('triggered', sev, 'resolve').ok).toBe(sev === 'SEV4');
  });

  it.each(severities)('reopen: only from resolved (%s)', (sev) => {
    expect(nextStatus('resolved', sev, 'reopen')).toEqual({ ok: true, next: 'triggered' });
    expect(nextStatus('triggered', sev, 'reopen')).toEqual({ ok: false, reason: 'incident is not resolved' });
    expect(nextStatus('acknowledged', sev, 'reopen').ok).toBe(false);
  });
});
