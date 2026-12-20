import mongoose from 'mongoose';
import { z } from 'zod';
import Conversation from '#app/models/Conversation';
import Message from '#app/models/Message';
import { HttpError } from '#app/services/auth.service';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from '#app/services/direct-conversation.service';
import { objectIdSchema } from '#app/validations/conversation.validation';
import { clientMessageIdSchema } from '#app/validations/attachment.validation';
import { consumeAttachment, prepareAttachment } from '#app/services/attachment.service';
import {
  messageSendFingerprint,
  processMessageCreation,
  publicMessage,
  withReplyPreviews,
} from '#app/utils/messageHelper';
import { mutateMessage } from '#app/services/messageMutation.service';
import { requireVisiblePost } from '#app/services/feed.service';

const messageFields = {
  content: z.string().trim().max(2000, 'Message is too long').default(''),
  clientMessageId: clientMessageIdSchema.optional(),
  attachmentId: objectIdSchema.optional(),
  replyToId: objectIdSchema.optional(),
  sharedPostId: objectIdSchema.optional(),
};
const hasContent = ({ content, attachmentId, sharedPostId }) =>
  !!(content || attachmentId || sharedPostId);
const canAttach = ({ attachmentId, conversationId, clientMessageId }) =>
  !attachmentId || !!(conversationId && clientMessageId);
const canShare = ({ sharedPostId, clientMessageId }) => !sharedPostId || !!clientMessageId;
const directMessageSchema = z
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
const groupMessageSchema = z
  .object({ ...messageFields, conversationId: objectIdSchema })
  .refine(hasContent, 'Enter a message, attach a file, or share a post')
  .refine(canShare, 'Shared posts require a client message ID')
  .refine(canAttach, 'Attachments require a client message ID');

const findConversationForSender = async (conversationId, type, senderId, session) => {
  const conversation = await Conversation.findOne({
    _id: conversationId,
    type,
    'participants.userId': senderId,
  })
    .select('+directPairKey')
    .session(session);
  if (!conversation)
    throw new HttpError(404, 'Conversation not found or you are not a participant');
  return conversation;
};

const sendMessage = async (
  res,
  senderId,
  { content, clientMessageId, attachmentId, conversationId, replyToId, sharedPostId },
  resolveConversation,
) => {
  const upload =
    attachmentId &&
    (await prepareAttachment(conversationId, senderId, attachmentId, clientMessageId));
  const save = () =>
    retryDirectPairConflict(() =>
      mongoose.connection.transaction(
        async (session) => {
          const conversation = await resolveConversation(session);
          if (clientMessageId) {
            const existing = await Message.findOne({
              conversationId: conversation._id,
              senderId,
              clientMessageId,
            })
              .select('+sendFingerprint')
              .session(session);
            if (existing) {
              const savedFingerprint =
                existing.sendFingerprint ??
                messageSendFingerprint(
                  existing.content,
                  existing.attachment?._id,
                  existing.replyToId,
                  existing.sharedPostId,
                );
              if (
                savedFingerprint !==
                messageSendFingerprint(content, attachmentId, replyToId, sharedPostId)
              ) {
                throw new HttpError(
                  409,
                  'This message ID has already been used for different content',
                );
              }
              return { message: existing, created: false };
            }
          }
          if (
            replyToId &&
            !(await Message.exists({
              _id: replyToId,
              conversationId: conversation._id,
              deletedAt: null,
            }).session(session))
          ) {
            throw new HttpError(404, 'The original message is unavailable');
          }
          if (sharedPostId) await requireVisiblePost(sharedPostId, senderId, session);
          const attachment = attachmentId ? await consumeAttachment(upload, session) : undefined;
          return processMessageCreation(
            conversation,
            senderId,
            content,
            session,
            clientMessageId,
            attachment,
            replyToId,
            sharedPostId,
          );
        },
        { writeConcern: { w: 'majority' } },
      ),
    );

  const { message, created } = await save().catch((error) => {
    if (error.code !== 11000 || !error.keyPattern?.clientMessageId) throw error;
    return save();
  });
  const [data] = await withReplyPreviews([publicMessage(message)]);
  return res.status(created ? 201 : 200).json({ message: data });
};

const revision = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
const editMessageSchema = z.object({ content: z.string().trim().min(1).max(2000), revision });
const deleteMessageSchema = z.object({ revision });

const changeMessage = (schema) => async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const change = schema.parse(req.body);
  return res.json({
    message: await mutateMessage(conversationId, messageId, req.user._id, change),
  });
};

export const editMessage = changeMessage(editMessageSchema);
export const deleteMessage = changeMessage(deleteMessageSchema);

export const sendDirectMessage = async (req, res) => {
  const { recipientId, conversationId, ...message } = directMessageSchema.parse(req.body);
  const senderId = req.user._id;

  return sendMessage(res, senderId, { ...message, conversationId }, async (session) => {
    if (!conversationId) {
      await requireDirectFriendship(senderId, recipientId, session);
      return getOrCreateDirectConversation(senderId, recipientId, session);
    }

    const conversation = await findConversationForSender(
      conversationId,
      'direct',
      senderId,
      session,
    );
    const otherParticipant = conversation.participants.find(
      ({ userId }) => !userId.equals(senderId),
    );
    if (conversation.participants.length !== 2 || !otherParticipant) {
      throw new HttpError(409, 'Invalid direct conversation');
    }
    const actualRecipientId = otherParticipant.userId.toString();
    if (recipientId && recipientId !== actualRecipientId) {
      throw new HttpError(400, 'Recipient does not match the conversation');
    }
    await requireDirectFriendship(senderId, actualRecipientId, session);
    if (!conversation.directPairKey) {
      const canonical = await getOrCreateDirectConversation(senderId, actualRecipientId, session);
      if (!canonical._id.equals(conversation._id)) {
        throw new HttpError(
          409,
          'This direct conversation has been replaced. Reload conversations.',
        );
      }
    }
    return conversation;
  });
};

export const sendGroupMessage = async (req, res) => {
  const { conversationId, ...message } = groupMessageSchema.parse(req.body);
  const senderId = req.user._id;

  return sendMessage(res, senderId, { ...message, conversationId }, (session) =>
    findConversationForSender(conversationId, 'group', senderId, session),
  );
};
