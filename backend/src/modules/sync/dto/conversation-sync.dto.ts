import { z } from 'zod';

export const conversationSyncSchema = z.strictObject({
  cursor: z
    .string()
    .max(64)
    .regex(/^v1:[a-f0-9]{24}:\d{1,16}$/)
    .optional(),
});
