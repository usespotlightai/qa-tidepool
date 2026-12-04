import { createHash } from 'node:crypto';

/** Weak ETag over the exact response body string. */
export const weakEtag = (body: string): string =>
  `W/"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;

const opaque = (tag: string): string => (tag.startsWith('W/') ? tag.slice(2) : tag);

/** `If-None-Match` check using weak comparison: `*` matches, and a list matches if any entry does. */
export const etagMatches = (header: string | undefined, etag: string): boolean => {
  if (header === undefined) return false;
  return header
    .split(',')
    .map((t) => t.trim())
    .some((t) => t === '*' || (t !== '' && opaque(t) === opaque(etag)));
};
