import { z } from 'zod';
import { objectIdSchema, uuidV4Schema } from '#app/shared/identifiers';

export const feedPageQuerySchema = z.object({ cursor: objectIdSchema.optional() });
const submission = (max: number) =>
  z.object({
    content: z.string().trim().min(1).max(max),
    clientRequestId: uuidV4Schema,
  });
export const createPostSchema = submission(2000);
export const createCommentSchema = submission(1000);

export type FeedSubmission = z.output<typeof createPostSchema>;
