import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: '..',
  test: {
    environment: 'node',
    include: ['cli/test/**/*.test.ts', 'api/test/**/*.test.ts'],
    env: { TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS: '1' },
  },
});
