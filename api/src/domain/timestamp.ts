import { z } from 'zod';

export const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Required string query field: ISO-8601 with an offset. Callers add `.optional()` where it is not required. */
export const timestamp = (field: string) =>
  z
    .string({ error: (i) => (i.input === undefined ? `${field} is required` : `${field} must be a string`) })
    .refine((v) => ISO_WITH_OFFSET.test(v) && !Number.isNaN(new Date(v).getTime()), {
      message: `${field} must be an ISO-8601 timestamp with an offset`,
    });
