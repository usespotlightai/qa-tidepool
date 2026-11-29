import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A 404 must name the missing resource and its id, e.g. `incident 12 not found`.
// The catch-all unknown-route handler in app.ts has no resource, so it is exempt.
describe('404 messages', () => {
  it('no route returns a bare "not found"', () => {
    const dir = join(__dirname, '..', 'src', 'routes');
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      readFileSync(join(dir, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/error:\s*['"`]not found['"`]/i.test(line)) offenders.push(`${file}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
