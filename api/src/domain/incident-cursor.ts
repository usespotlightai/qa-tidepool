import { z } from 'zod';

export interface IncidentCursor {
  created_at: string;
  id: number;
}

const cursorSchema = z.object({ c: z.string().min(1), i: z.number().int().positive() });

/** Opaque to clients: base64url of the last row's (created_at, id). */
export function encodeCursor(row: IncidentCursor): string {
  return Buffer.from(JSON.stringify({ c: row.created_at, i: row.id })).toString('base64url');
}

/** Returns undefined for anything that is not a cursor this module made. */
export function decodeCursor(raw: string): IncidentCursor | undefined {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? { created_at: parsed.data.c, id: parsed.data.i } : undefined;
  } catch {
    return undefined;
  }
}
