import { z } from 'zod';

export const severitySchema = z.enum(['SEV1', 'SEV2', 'SEV3', 'SEV4']);
export const statusSchema = z.enum(['triggered', 'acknowledged', 'resolved']);

export type Severity = z.infer<typeof severitySchema>;
export type IncidentStatus = z.infer<typeof statusSchema>;

// SEV1 -> 1 … SEV4 -> 4, in the order of severitySchema.
export const severityRank = (s: Severity): number => severitySchema.options.indexOf(s) + 1;

// Rank for SQL readers; falls back to the text for rows written without a rank.
export const SEVERITY_RANK_SQL = 'COALESCE(severity_rank, CAST(substr(severity, 4) AS INTEGER))';
