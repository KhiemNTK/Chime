import type { Request, Response } from 'express';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import { objectIdSchema } from '#app/shared/identifiers';
import {
  getMessagesQuerySchema,
  searchMessagesQuerySchema,
} from '#app/modules/messages/dto/message-query.dto';
import {
  getMessageContextService,
  getMessagesService,
  searchMessagesService,
} from '#app/modules/messages/message-query.service';

export const getMessages = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { limit, cursor } = getMessagesQuerySchema.parse(req.query);
  const result = await getMessagesService(
    conversationId,
    limit,
    cursor,
    authenticatedUser(req)._id,
  );
  return res.status(200).json(result);
};

export const searchMessages = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const query = searchMessagesQuerySchema.parse(req.query);
  const result = await searchMessagesService(conversationId, authenticatedUser(req)._id, query);
  return res.status(200).json(result);
};

export const getMessageContext = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const result = await getMessageContextService(
    conversationId,
    messageId,
    authenticatedUser(req)._id,
  );
  return res.status(200).json(result);
};
