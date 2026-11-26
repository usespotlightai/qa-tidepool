import { z } from 'zod';

export const severitySchema = z.enum(['SEV1', 'SEV2', 'SEV3', 'SEV4']);
export const statusSchema = z.enum(['triggered', 'acknowledged', 'resolved']);

export type Severity = z.infer<typeof severitySchema>;
export type IncidentStatus = z.infer<typeof statusSchema>;
