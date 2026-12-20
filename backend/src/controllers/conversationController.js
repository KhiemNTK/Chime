import * as conversationService from '../services/conversation.service.js';
import { io } from '../socket/index.js';
import { emitToConversationParticipants, userRoom } from '../socket/conversationRooms.js';
import { updateGroup } from '../services/group.service.js';
import {
  createConversationSchema,
  getConversationsQuerySchema,
  getMessagesQuerySchema,
  markAsSeenSchema,
  objectIdSchema,
  searchMessagesQuerySchema,
  updateGroupSchema,
} from '../validations/conversation.validation.js';

export const validateCreateConversation = (req, res, next) => {
  req.body = createConversationSchema.parse(req.body);
  next();
};

export const createConversation = async (req, res) => {
  const conversation = await conversationService.createConversationService(req.user._id, req.body);
  emitToConversationParticipants(io, conversation, 'conversation-created', {
    conversationId: conversation._id.toString(),
  });
  const summary = conversationService.formatSidebarConversation(conversation.toObject());
  const userId = req.user._id.toString();
  summary.unreadCounts = { [userId]: summary.unreadCounts[userId] ?? 0 };
  if (summary.type === 'direct') summary.isPrimaryDirect = true;
  return res.status(201).json({ conversation: summary });
};

export const getConversations = async (req, res) => {
  const { limit, cursor } = getConversationsQuerySchema.parse(req.query);
  const page = await conversationService.getConversationsService(req.user._id, limit, cursor);
  return res.status(200).json(page);
};

export const getConversation = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const conversation = await conversationService.getConversationService(
    req.user._id,
    conversationId,
  );
  return res.status(200).json({ conversation });
};

export const getMessages = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { limit, cursor } = getMessagesQuerySchema.parse(req.query);
  const result = await conversationService.getMessagesService(
    conversationId,
    limit,
    cursor,
    req.user._id,
  );
  return res.status(200).json(result);
};

export const markAsSeen = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { lastMessageId } = markAsSeenSchema.parse(req.body ?? {});
  const result = await conversationService.markAsSeenService(
    conversationId,
    req.user._id,
    lastMessageId,
  );
  return res.status(200).json(result);
};

export const searchMessages = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const query = searchMessagesQuerySchema.parse(req.query);
  const result = await conversationService.searchMessagesService(
    conversationId,
    req.user._id,
    query,
  );
  return res.status(200).json(result);
};

export const getMessageContext = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const result = await conversationService.getMessageContextService(
    conversationId,
    messageId,
    req.user._id,
  );
  return res.status(200).json(result);
};

export const manageGroup = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const change = updateGroupSchema.parse(req.body);
  const { conversation, removedUserId } = await updateGroup(conversationId, req.user._id, change);
  const update = { conversationId, revision: conversation.group.revision };
  emitToConversationParticipants(io, conversation, 'group-updated', update);
  if (removedUserId) io.to(userRoom(removedUserId)).emit('group-access-revoked', update);
  return res.status(200).json({ ...update, left: removedUserId === String(req.user._id) });
};
