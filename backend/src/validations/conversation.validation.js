import { z } from 'zod';
import mongoose from 'mongoose';

export const objectIdSchema = z
  .string()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), {
    message: 'Invalid ID format',
  })
  .transform((val) => val.toLowerCase());

export const createConversationSchema = z
  .object({
    type: z.enum(['direct', 'group'], { error: 'Conversation type must be direct or group' }),
    memberIds: z.array(objectIdSchema).min(1, 'At least one member ID is required'),
    name: z.string().trim().optional(),
  })
  .refine(
    (data) => {
      if (data.type === 'group') {
        return !!data.name;
      }
      return true;
    },
    {
      message: 'Group name is required for group conversations',
      path: ['name'],
    },
  );

export const getMessagesQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'Limit must be an integer between 1 and 100')
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .optional()
    .transform((value) => value ?? 50),
  cursor: objectIdSchema.optional(),
});

export const markAsSeenSchema = z.object({ lastMessageId: objectIdSchema.optional() });
