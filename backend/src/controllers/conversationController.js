import asyncHandler from 'express-async-handler';
import * as conversationService from '../services/conversation.service.js';
import { io } from '../socket/index.js';
import { emitToConversationParticipants } from '../socket/conversationRooms.js';
import {
  createConversationSchema,
  getMessagesQuerySchema,
  markAsSeenSchema,
  objectIdSchema,
} from '../validations/conversation.validation.js';

export const validateCreateConversation = (req, res, next) => {
  req.body = createConversationSchema.parse(req.body);
  next();
};

export const createConversation = asyncHandler(async (req, res) => {
  const conversation = await conversationService.createConversationService(req.user._id, req.body);
  emitToConversationParticipants(io, conversation, 'conversation-created', {
    conversationId: conversation._id.toString(),
  });
  return res.status(201).json({ conversation });
});

export const getConversations = asyncHandler(async (req, res) => {
  const conversations = await conversationService.getConversationsService(req.user._id);
  return res.status(200).json({ conversations });
});

export const getMessages = asyncHandler(async (req, res) => {
  const { conversationId } = req.params;
  const { limit, cursor } = req.query;
  const userId = req.user._id;

  objectIdSchema.parse(conversationId);
  const validatedQuery = getMessagesQuerySchema.parse({ limit, cursor });

  const result = await conversationService.getMessagesService(
    conversationId,
    validatedQuery.limit,
    validatedQuery.cursor,
    userId,
  );
  return res.status(200).json(result);
});
export const markAsSeen = asyncHandler(async (req, res) => {
  const { conversationId } = req.params;
  const userId = req.user._id;

  objectIdSchema.parse(conversationId);

  const { lastMessageId } = markAsSeenSchema.parse(req.body ?? {});
  const result = await conversationService.markAsSeenService(conversationId, userId, lastMessageId);
  return res.status(200).json(result);
});
