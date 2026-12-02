import { describe, expect, it } from 'vitest';
import config from '../vitest.config.js';

// Slow fixture tests (old-schema file DBs) took 5-15 s in a loaded sandbox and hit vitest's 5 s default.
describe('vitest config', () => {
  it('sets a default test timeout well above the 5 s vitest default', () => {
    expect(config.test?.testTimeout ?? 5_000).toBeGreaterThanOrEqual(30_000);
  });
});
