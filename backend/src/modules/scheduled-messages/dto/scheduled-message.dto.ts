import { z } from 'zod';
import { objectIdSchema, uuidV4Schema } from '#app/shared/identifiers';

const utcInstant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const cursor = z
  .string()
  .max(80)
  .transform((value) => value.split('~'))
  .pipe(z.tuple([utcInstant, objectIdSchema]));

export const scheduledConversationParams = z.object({ conversationId: objectIdSchema });
export const scheduledMessageParams = scheduledConversationParams.extend({
  scheduleId: objectIdSchema,
});

export const createScheduledMessageSchema = z.strictObject({
  content: z.string().trim().min(1).max(2000),
  clientRequestId: uuidV4Schema,
  sendAt: utcInstant,
  replyToId: objectIdSchema.optional(),
});

export const listScheduledMessagesSchema = z.strictObject({
  view: z.enum(['pending', 'history']).default('pending'),
  cursor: cursor.optional(),
});

export type CreateScheduledMessageInput = z.output<typeof createScheduledMessageSchema>;
export type ListScheduledMessagesInput = z.output<typeof listScheduledMessagesSchema>;
