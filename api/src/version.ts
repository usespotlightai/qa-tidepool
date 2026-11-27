import { readFileSync } from 'node:fs';
import { z } from 'zod';

const pkg = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));

export const version: string = pkg.version;
