import type { Client } from './client.js';
import { UsageError } from './errors.js';
import type { Service } from './types.js';

/**
 * Finds a service by id (all digits) or by exact, case-insensitive name.
 * A service whose name is all digits is reachable only by id.
 */
export async function resolveService(client: Client, ref: string): Promise<Service> {
  const wanted = ref.trim();
  const services = await client.listServices();
  const matches = /^\d+$/.test(wanted)
    ? services.filter((s) => s.id === Number(wanted))
    : services.filter((s) => s.name.toLowerCase() === wanted.toLowerCase());
  const [match] = matches;
  if (matches.length > 1) {
    throw new UsageError(`ambiguous service "${wanted}": matches ${matches.map((s) => s.name).join(', ')}`);
  }
  if (match) return match;
  const names = services.map((s) => s.name);
  throw new UsageError(
    names.length === 0
      ? `unknown service "${wanted}"; no services exist`
      : `unknown service "${wanted}"; available: ${names.join(', ')}`,
  );
}
