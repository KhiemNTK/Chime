import mongoose from 'mongoose';
import { z } from 'zod';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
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
const messageFields = {
  content: contentSchema,
  clientMessageId: z
    .uuidv4()
    .transform((id) => id.toLowerCase())
    .optional(),
};
const directMessageSchema = z
  .object({
    ...messageFields,
    conversationId: objectIdSchema.optional(),
    recipientId: objectIdSchema.optional(),
  })
  .refine(({ conversationId, recipientId }) => conversationId || recipientId, {
    message: 'Recipient ID or Conversation ID is required',
  });
const groupMessageSchema = z.object({ ...messageFields, conversationId: objectIdSchema });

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

const sendMessage = async (res, senderId, { content, clientMessageId }, resolveConversation) => {
  const save = () =>
    retryDirectPairConflict(() =>
      mongoose.connection.transaction(async (session) => {
        const conversation = await resolveConversation(session);
        if (clientMessageId) {
          const existing = await Message.findOne({
            conversationId: conversation._id,
            senderId,
            clientMessageId,
          }).session(session);
          if (existing) {
            if (existing.content !== content) {
              throw new HttpError(
                409,
                'This message ID has already been used for different content',
              );
            }
            return { message: existing, updatedConversation: null };
          }
        }
        return processMessageCreation(conversation, senderId, content, session, clientMessageId);
      }),
    );

  const { message, updatedConversation } = await save().catch((error) => {
    if (error.code !== 11000 || !error.keyPattern?.clientMessageId) throw error;
    return save();
  });
  if (!updatedConversation) return res.status(200).json({ message });

  emitNewMessage(io, updatedConversation, message);
  return res.status(201).json({ message });
};

export const sendDirectMessage = async (req, res) => {
  const { recipientId, conversationId, ...message } = directMessageSchema.parse(req.body);
  const senderId = req.user._id;

  return sendMessage(res, senderId, message, async (session) => {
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

  return sendMessage(res, senderId, message, (session) =>
    findConversationForSender(conversationId, 'group', senderId, session),
  );
};
