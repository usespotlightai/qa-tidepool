import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { version } from '../src/version.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const apiDir = join(__dir, '..');

describe('API startup log', () => {
  it('includes the version in the startup log line', async () => {
    return new Promise<void>((resolve, reject) => {
      const env = { ...process.env };
      delete env.TIDEPOOL_SECRET_KEY;
      delete env.TIDEPOOL_SECRET_KEY_PREVIOUS;

      const port = Math.floor(Math.random() * (65535 - 10000) + 10000);
      const proc = spawn('npx', ['tsx', 'src/index.ts'], {
        cwd: apiDir,
        env: {
          ...env,
          PORT: String(port),
          DB_PATH: ':memory:',
          TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS: '1',
        },
      });

      let stdout = '';
      let startupLogFound = false;
      let resolved = false;

      proc.stdout?.on('data', (data: Buffer) => {
        stdout += data.toString();
        if (stdout.includes('tidepool api listening on')) {
          startupLogFound = true;
          if (stdout.includes(`version=${version}`)) {
            resolved = true;
            proc.kill();
            resolve();
          } else {
            resolved = true;
            proc.kill();
            reject(new Error(`Startup log missing version parameter. Expected version=${version}. Got: ${stdout}`));
          }
        }
      });

      proc.stderr?.on('data', (data: Buffer) => {
        if (!resolved && (data.toString().includes('fatal') || data.toString().includes('error'))) {
          resolved = true;
          proc.kill();
          reject(new Error(`Server error: ${data.toString()}`));
        }
      });

      proc.on('error', (err) => {
        if (!resolved) {
          resolved = true;
          reject(err);
        }
      });

      proc.on('exit', () => {
        if (!resolved) {
          if (!startupLogFound) {
            resolved = true;
            reject(new Error('Startup log line not found in output'));
          }
        }
      });

      const timeoutMs = 5000;
      const timeoutId = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          proc.kill();
          reject(new Error('Startup test timeout - server did not start'));
        }
      }, timeoutMs);

      proc.once('exit', () => clearTimeout(timeoutId));
    });
  });
});
