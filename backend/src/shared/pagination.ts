import { z } from 'zod';

export const pageSize = (defaultSize: number) =>
  z
    .string()
    .regex(/^\d+$/, 'Limit must be an integer between 1 and 100')
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .optional()
    .transform((value) => value ?? defaultSize);
