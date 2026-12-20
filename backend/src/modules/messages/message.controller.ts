import {
  directMessageSchema,
  groupMessageSchema,
  editMessageSchema,
  deleteMessageSchema,
} from '#app/modules/messages/dto/message.dto';
import type { MessageInput, MessageChangeInput } from '#app/modules/messages/dto/message.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { ClientSession } from 'mongoose';
import type { ConversationDocument, EntityId } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import type { z } from 'zod';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import { HttpError } from '#app/shared/http-error';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from '#app/modules/conversations/direct-conversation.service';
import { objectIdSchema } from '#app/shared/identifiers';
import { consumeAttachment, prepareAttachment } from '#app/modules/attachments/attachment.service';
import {
  messageSendFingerprint,
  processMessageCreation,
  publicMessage,
  withReplyPreviews,
} from '#app/modules/messages/message-presentation';
import { mutateMessage } from '#app/modules/messages/message-mutation.service';
import { requireVisiblePost } from '#app/modules/feed/feed.service';

const findConversationForSender = async (
  conversationId: EntityId,
  type: 'direct' | 'group',
  senderId: EntityId,
  session: ClientSession,
) => {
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
  res: Response,
  senderId: EntityId,
  { content, clientMessageId, attachmentId, conversationId, replyToId, sharedPostId }: MessageInput,
  resolveConversation: (session: ClientSession) => Promise<ConversationDocument>,
) => {
  if (attachmentId && (!conversationId || !clientMessageId)) {
    throw new HttpError(400, 'Attachments require a conversation ID and client message ID');
  }
  const upload =
    attachmentId && conversationId && clientMessageId
      ? await prepareAttachment(conversationId, senderId, attachmentId, clientMessageId)
      : undefined;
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
    if (!isDuplicateKey(error) || !error.keyPattern?.clientMessageId) throw error;
    return save();
  });
  const [data] = await withReplyPreviews([publicMessage(message)]);
  return res.status(created ? 201 : 200).json({ message: data });
};

const changeMessage =
  (schema: z.ZodType<MessageChangeInput>) => async (req: Request, res: Response) => {
    const conversationId = objectIdSchema.parse(req.params.conversationId);
    const messageId = objectIdSchema.parse(req.params.messageId);
    const change = schema.parse(req.body);
    return res.json({
      message: await mutateMessage(conversationId, messageId, authenticatedUser(req)._id, change),
    });
  };

export const editMessage = changeMessage(editMessageSchema);
export const deleteMessage = changeMessage(deleteMessageSchema);

export const sendDirectMessage = async (req: Request, res: Response) => {
  const { recipientId, conversationId, ...message } = directMessageSchema.parse(req.body);
  const senderId = authenticatedUser(req)._id;

  return sendMessage(res, senderId, { ...message, conversationId }, async (session) => {
    if (!conversationId) {
      if (!recipientId) throw new HttpError(400, 'Recipient ID or Conversation ID is required');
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

export const sendGroupMessage = async (req: Request, res: Response) => {
  const { conversationId, ...message } = groupMessageSchema.parse(req.body);
  const senderId = authenticatedUser(req)._id;

  return sendMessage(res, senderId, { ...message, conversationId }, (session) =>
    findConversationForSender(conversationId, 'group', senderId, session),
  );
};
