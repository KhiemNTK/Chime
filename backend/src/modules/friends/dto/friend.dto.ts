import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';

export const friendRequestSchema = z.object({
  to: objectIdSchema,
  message: z.string().trim().max(300).optional(),
});
