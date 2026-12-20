import { pageSize } from '#app/shared/pagination';
import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';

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

export type CreateConversationInput = z.output<typeof createConversationSchema>;
export type GroupChangeInput = z.output<typeof updateGroupSchema>;
