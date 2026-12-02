import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS: '1' },
    include: ['test/**/*.test.ts'],
  },
});
