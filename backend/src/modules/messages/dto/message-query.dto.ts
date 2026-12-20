import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';
import { pageSize } from '#app/shared/pagination';

export const getMessagesQuerySchema = z.object({
  limit: pageSize(50),
  cursor: objectIdSchema.optional(),
});

export const searchMessagesQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((value) => /[\p{L}\p{N}]/u.test(value), {
      message: 'Enter a word or phrase to search',
    }),
  cursor: objectIdSchema.optional(),
});

export type MessageSearchQuery = z.output<typeof searchMessagesQuerySchema>;
