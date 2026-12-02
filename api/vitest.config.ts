import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS: '1' },
    // Tests open file DBs and build old-schema fixtures; under a loaded sandbox they take 5-15 s, so the 5 s default is too tight.
    testTimeout: 30_000,
    include: ['test/**/*.test.ts'],
  },
});
