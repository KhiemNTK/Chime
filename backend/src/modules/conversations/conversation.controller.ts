import { objectIdSchema } from '#app/shared/identifiers';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response, NextFunction } from 'express';
import * as conversationService from '#app/modules/conversations/conversation.service';
import { io } from '#app/socket/index';
import { emitToConversationParticipants, userRoom } from '#app/socket/conversationRooms';
import { updateGroup } from '#app/modules/conversations/group.service';
import { publishChannelChanges } from '#app/modules/channels/channel.events';
import {
  createConversationSchema,
  getConversationsQuerySchema,
  markAsSeenSchema,
  updateGroupSchema,
} from '#app/modules/conversations/dto/conversation.dto';

export const validateCreateConversation = (req: Request, _res: Response, next: NextFunction) => {
  req.body = createConversationSchema.parse(req.body);
  next();
};

export const createConversation = async (req: Request, res: Response) => {
  const conversation = await conversationService.createConversationService(
    authenticatedUser(req)._id,
    req.body,
  );
  emitToConversationParticipants(io, conversation, 'conversation-created', {
    conversationId: conversation._id.toString(),
  });
  const summary = conversationService.formatSidebarConversation(conversation.toObject());
  const userId = authenticatedUser(req)._id.toString();
  summary.unreadCounts = { [userId]: summary.unreadCounts[userId] ?? 0 };
  if (summary.type === 'direct') summary.isPrimaryDirect = true;
  return res.status(201).json({ conversation: summary });
};

export const getConversations = async (req: Request, res: Response) => {
  const { limit, cursor } = getConversationsQuerySchema.parse(req.query);
  const page = await conversationService.getConversationsService(
    authenticatedUser(req)._id,
    limit,
    cursor,
  );
  return res.status(200).json(page);
};

export const getConversation = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const conversation = await conversationService.getConversationService(
    authenticatedUser(req)._id,
    conversationId,
  );
  return res.status(200).json({ conversation });
};

export const markAsSeen = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { lastMessageId } = markAsSeenSchema.parse(req.body ?? {});
  const result = await conversationService.markAsSeenService(
    conversationId,
    authenticatedUser(req)._id,
    lastMessageId,
  );
  return res.status(200).json(result);
};

export const manageGroup = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const change = updateGroupSchema.parse(req.body);
  const { conversation, removedUserId, channelChanges } = await updateGroup(
    conversationId,
    authenticatedUser(req)._id,
    change,
  );
  const update = { conversationId, revision: conversation.group?.revision ?? 0 };
  emitToConversationParticipants(io, conversation, 'group-updated', update);
  if (removedUserId) io.to(userRoom(removedUserId)).emit('group-access-revoked', update);
  publishChannelChanges(conversationId, channelChanges);
  return res
    .status(200)
    .json({ ...update, left: removedUserId === String(authenticatedUser(req)._id) });
};
