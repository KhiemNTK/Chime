import type { FilterQuery, Types } from 'mongoose';
import type { EntityId, MessageRecord, PublicUser } from '#app/types/database';
import Message from '#app/modules/messages/message.model';
import { requireConversationMember } from '#app/modules/conversations/conversation.service';
import { HttpError } from '#app/shared/http-error';
import { withReplyPreviews } from '#app/modules/messages/message-presentation';
import { withMessageReceipts } from '#app/modules/messages/message-receipt.service';

type PopulatedMessage = Omit<MessageRecord, 'senderId'> & { senderId: PublicUser };

const messageSender = {
  path: 'senderId',
  select: 'displayName avatarUrl',
  options: { lean: true },
  transform: (user: PublicUser | null, id: EntityId) => user ?? { _id: id },
};

const formatMessage = ({ senderId: user, ...message }: PopulatedMessage) => {
  const senderId = user?._id?.toString() ?? '';
  return {
    ...message,
    senderId,
    sender: {
      _id: senderId,
      displayName: user && 'displayName' in user ? (user.displayName ?? null) : null,
      avatarUrl: user && 'avatarUrl' in user ? (user.avatarUrl ?? null) : null,
    },
  };
};

const findMessages = (query: FilterQuery<MessageRecord>, order: 1 | -1, limit: number) =>
  Message.find(query).sort({ sequence: order, _id: order }).limit(limit).lean();

const messagesBefore = ({ _id, sequence }: Pick<MessageRecord, '_id' | 'sequence'>) =>
  sequence == null
    ? { sequence: null, _id: { $lt: _id } }
    : { $or: [{ sequence: { $lt: sequence } }, { sequence: null }] };

const messagesAfter = ({ _id, sequence }: Pick<MessageRecord, '_id' | 'sequence'>) =>
  sequence == null
    ? { $or: [{ sequence: { $gt: 0 } }, { sequence: null, _id: { $gt: _id } }] }
    : { sequence: { $gt: sequence } };

const getMessageAnchor = async (conversationId: EntityId, messageId: EntityId, fields?: string) => {
  const query = Message.findOne({ conversationId, _id: messageId });
  if (fields) query.select(fields);
  const anchor = await query.lean();
  if (!anchor) throw new HttpError(404, 'Message not found in this conversation');
  return anchor;
};

export const formatMessages = async (messages: MessageRecord[]) => {
  await Message.populate(messages, messageSender);
  return withMessageReceipts((await withReplyPreviews(messages)).map(formatMessage));
};

export const getMessagesService = async (
  conversationId: EntityId,
  limit: number,
  cursor: EntityId | undefined,
  userId: EntityId,
  direction: 'older' | 'newer' = 'older',
) => {
  await requireConversationMember(conversationId, userId);
  if (direction === 'newer' && !cursor) throw new HttpError(400, 'A newer cursor is required');

  const query = { conversationId };

  if (cursor) {
    Object.assign(
      query,
      (direction === 'older' ? messagesBefore : messagesAfter)(
        await getMessageAnchor(conversationId, cursor, 'sequence'),
      ),
    );
  }

  const messages = await findMessages(query, direction === 'older' ? -1 : 1, limit + 1).maxTimeMS(
    3000,
  );

  let nextCursor: Types.ObjectId | null = null;

  if (messages.length > limit) {
    messages.pop();
    const lastMessage = messages[messages.length - 1];
    nextCursor = lastMessage._id;
  }

  const formatted = await formatMessages(direction === 'older' ? messages.reverse() : messages);
  await requireConversationMember(conversationId, userId);
  return { messages: formatted, nextCursor };
};

export const searchPageSize = 20;
const contextRadius = 12;

export const messageSearchTerms = (query: string) =>
  query
    .normalize('NFC')
    .match(/[\p{L}\p{N}\p{M}]+/gu)
    ?.join(' ') ?? '';

export const handleSearchTimeout = (error: unknown): never => {
  if (typeof error === 'object' && error && 'code' in error && error.code === 50)
    throw new HttpError(503, 'Search took too long. Try a more specific phrase.');
  throw error;
};

export const searchMessagesService = async (
  conversationId: EntityId,
  userId: EntityId,
  { q, cursor }: { q: string; cursor?: EntityId },
) => {
  await requireConversationMember(conversationId, userId);
  const query = {
    conversationId,
    deletedAt: null,
    $text: { $search: `"${messageSearchTerms(q)}"` },
    ...(cursor && messagesBefore(await getMessageAnchor(conversationId, cursor, 'sequence'))),
  };
  const messages = await findMessages(query, -1, searchPageSize + 1)
    .maxTimeMS(3000)
    .catch(handleSearchTimeout);
  const hasMore = messages.length > searchPageSize;
  if (hasMore) messages.pop();
  const formatted = await formatMessages(messages);
  await requireConversationMember(conversationId, userId);
  return {
    messages: formatted,
    nextCursor: hasMore ? (messages.at(-1)?._id ?? null) : null,
  };
};

export const getMessageContextService = async (
  conversationId: EntityId,
  messageId: EntityId,
  userId: EntityId,
) => {
  await requireConversationMember(conversationId, userId);
  const anchor = await getMessageAnchor(conversationId, messageId);
  const [older, newer] = await Promise.all([
    findMessages({ conversationId, ...messagesBefore(anchor) }, -1, contextRadius + 1).maxTimeMS(
      3000,
    ),
    findMessages({ conversationId, ...messagesAfter(anchor) }, 1, contextRadius + 1).maxTimeMS(
      3000,
    ),
  ]);
  const hasOlder = older.length > contextRadius;
  const hasNewer = newer.length > contextRadius;
  if (hasOlder) older.pop();
  if (hasNewer) newer.pop();
  const messages = await formatMessages([...older.reverse(), anchor, ...newer]);
  await requireConversationMember(conversationId, userId);
  return {
    anchorId: anchor._id,
    messages,
    olderCursor: hasOlder ? messages[0]._id : null,
    newerCursor: hasNewer ? messages.at(-1)!._id : null,
  };
};
