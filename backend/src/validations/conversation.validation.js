import { z } from 'zod';
import mongoose from 'mongoose';

export const objectIdSchema = z
  .string()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), {
    message: 'Invalid ID format',
  })
  .transform((val) => val.toLowerCase());

export const MAX_GROUP_PARTICIPANTS = 100;
const groupName = z.string().trim().min(1).max(100);

export const createConversationSchema = z
  .object({
    type: z.enum(['direct', 'group'], { error: 'Conversation type must be direct or group' }),
    memberIds: z
      .array(objectIdSchema)
      .min(1, 'At least one member ID is required')
      .max(MAX_GROUP_PARTICIPANTS),
    name: z.string().trim().max(100).optional(),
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

const pageSize = (defaultSize) =>
  z
    .string()
    .regex(/^\d+$/, 'Limit must be an integer between 1 and 100')
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .optional()
    .transform((value) => value ?? defaultSize);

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

const conversationCursor = z.tuple([
  z.union([
    z.literal('null').transform(() => null),
    z.iso.datetime().transform((value) => new Date(value)),
  ]),
  objectIdSchema,
]);

export const getConversationsQuerySchema = z.object({
  limit: pageSize(25),
  cursor: z
    .string()
    .max(60)
    .transform((value) => value.split('~'))
    .pipe(conversationCursor)
    .optional(),
});

export const markAsSeenSchema = z.object({ lastMessageId: objectIdSchema.optional() });

export const updateGroupSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: groupName }),
  z.object({
    action: z.literal('add-members'),
    memberIds: z.array(objectIdSchema).min(1).max(MAX_GROUP_PARTICIPANTS),
  }),
  z.object({ action: z.literal('remove-member'), memberId: objectIdSchema }),
  z.object({ action: z.literal('transfer-owner'), memberId: objectIdSchema }),
  z.object({ action: z.literal('leave') }),
]);
