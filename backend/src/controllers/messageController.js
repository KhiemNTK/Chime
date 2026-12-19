import mongoose from 'mongoose';
import { z } from 'zod';
import Conversation from '../models/Conversation.js';
import { HttpError } from '../services/auth.service.js';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from '../services/direct-conversation.service.js';
import { objectIdSchema } from '../validations/conversation.validation.js';
import { emitNewMessage, processMessageCreation } from '../utils/messageHelper.js';
import { io } from '../socket/index.js';

const contentSchema = z
  .string()
  .trim()
  .min(1, 'Content is required')
  .max(2000, 'Message is too long');
const directMessageSchema = z
  .object({
    content: contentSchema,
    conversationId: objectIdSchema.optional(),
    recipientId: objectIdSchema.optional(),
  })
  .refine(({ conversationId, recipientId }) => conversationId || recipientId, {
    message: 'Recipient ID or Conversation ID is required',
  });
const groupMessageSchema = z.object({ content: contentSchema, conversationId: objectIdSchema });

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

export const sendDirectMessage = async (req, res) => {
  const { recipientId, conversationId, content } = directMessageSchema.parse(req.body);
  const senderId = req.user._id;

  const { message, updatedConversation } = await retryDirectPairConflict(() =>
    mongoose.connection.transaction(async (session) => {
      if (!conversationId) {
        await requireDirectFriendship(senderId, recipientId, session);
        const conversation = await getOrCreateDirectConversation(senderId, recipientId, session);
        return processMessageCreation(conversation, senderId, content, session);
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
      return processMessageCreation(conversation, senderId, content, session);
    }),
  );

  emitNewMessage(io, updatedConversation, message);
  return res.status(201).json({ message });
};

export const sendGroupMessage = async (req, res) => {
  const { conversationId, content } = groupMessageSchema.parse(req.body);
  const senderId = req.user._id;

  const { message, updatedConversation } = await mongoose.connection.transaction(
    async (session) => {
      const conversation = await findConversationForSender(
        conversationId,
        'group',
        senderId,
        session,
      );
      return processMessageCreation(conversation, senderId, content, session);
    },
  );

  emitNewMessage(io, updatedConversation, message);
  return res.status(201).json({ message });
};
