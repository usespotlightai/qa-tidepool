import { createSecretBox } from '../src/webhook-secrets.js';

export const TEST_KEY = Buffer.alloc(32, 7);
export const testSecrets = createSecretBox(TEST_KEY);
