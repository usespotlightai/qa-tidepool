import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// SSRF guard for webhook targets. checkWebhookUrl runs at create/update; assertPublicHost runs at
// delivery/ping time (DNS). Redirects are never followed (see attemptSend), so no per-hop check.

export type Resolver = (host: string) => Promise<string[]>;

/** TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS=1 disables the guard. Read at call time so tests can toggle it. */
export function allowPrivate(): boolean {
  return process.env.TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS === '1';
}

const defaultResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

function isPrivateV4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    a >= 224
  );
}

// Parses an IPv6 literal into 8 16-bit groups (handles "::" and a trailing dotted IPv4).
function parseV6(ip: string): number[] | null {
  let s = ip.split('%')[0]!;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const o = dotted[1]!.split('.').map(Number);
    s = s.slice(0, -dotted[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ':' + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

export function isPrivateAddress(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, '');
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind !== 6) return false;
  const g = parseV6(ip);
  if (!g) return true; // unparseable: refuse
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isPrivateV4(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`); // ::ffff:a.b.c.d
  }
  return false;
}

const isLocalName = (host: string): boolean => {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost');
};

/** Error message for a URL that targets a private/loopback host, else null. */
export function checkWebhookUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'must be an http or https URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'must be an http or https URL';
  // The WHATWG parser normalises decimal/hex/octal IPv4 hosts to dotted form.
  if (isLocalName(u.hostname) || isPrivateAddress(u.hostname)) {
    return 'must not target localhost or a private address';
  }
  return null;
}

/** Throws if the host is, or resolves to, a private address. Any private answer refuses. */
export async function assertPublicHost(hostname: string, resolve: Resolver = defaultResolver): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  const refuse = (ip: string): never => {
    throw new Error(`webhook target refused: ${host} resolves to private address ${ip}`);
  };
  if (isLocalName(host)) refuse('localhost');
  if (isIP(host)) {
    if (isPrivateAddress(host)) refuse(host);
    return;
  }
  for (const ip of await resolve(host)) if (isPrivateAddress(ip)) refuse(ip);
}
