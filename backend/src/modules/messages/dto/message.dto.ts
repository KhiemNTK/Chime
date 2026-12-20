import { z } from 'zod';
import { objectIdSchema, uuidV4Schema } from '#app/shared/identifiers';

const messageFields = {
  content: z.string().trim().max(2000, 'Message is too long').default(''),
  clientMessageId: uuidV4Schema.optional(),
  attachmentId: objectIdSchema.optional(),
  replyToId: objectIdSchema.optional(),
  sharedPostId: objectIdSchema.optional(),
};
export type MessageInput = z.output<z.ZodObject<typeof messageFields>> & {
  conversationId?: string;
};

const hasContent = ({ content, attachmentId, sharedPostId }: MessageInput) =>
  !!(content || attachmentId || sharedPostId);
const canAttach = ({ attachmentId, conversationId, clientMessageId }: MessageInput) =>
  !attachmentId || !!(conversationId && clientMessageId);
const canShare = ({ sharedPostId, clientMessageId }: MessageInput) =>
  !sharedPostId || !!clientMessageId;
export const directMessageSchema = z
  .object({
    ...messageFields,
    conversationId: objectIdSchema.optional(),
    recipientId: objectIdSchema.optional(),
  })
  .refine(({ conversationId, recipientId }) => conversationId || recipientId, {
    message: 'Recipient ID or Conversation ID is required',
  })
  .refine(hasContent, 'Enter a message, attach a file, or share a post')
  .refine(canShare, 'Shared posts require a client message ID')
  .refine(
    ({ replyToId, conversationId }) => !replyToId || !!conversationId,
    'Replies require a conversation ID',
  )
  .refine(canAttach, 'Attachments require a conversation ID and client message ID');
export const groupMessageSchema = z
  .object({ ...messageFields, conversationId: objectIdSchema })
  .refine(hasContent, 'Enter a message, attach a file, or share a post')
  .refine(canShare, 'Shared posts require a client message ID')
  .refine(canAttach, 'Attachments require a client message ID');

const revision = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
export const editMessageSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  revision,
});
export const deleteMessageSchema = z.object({ revision });

export type MessageChangeInput =
  | z.output<typeof editMessageSchema>
  | z.output<typeof deleteMessageSchema>;
