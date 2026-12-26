import mongoose, { type ClientSession } from 'mongoose';
import type { EntityId } from '#app/types/database';
import type {
  AcknowledgeMessagesInput,
  MessageReceiptSummary,
} from '#app/modules/messages/dto/message-receipt.dto';
import MessageReceipt from '#app/modules/messages/message-receipt.model';
import Message from '#app/modules/messages/message.model';
import Conversation from '#app/modules/conversations/conversation.model';
import { assertAllowed, conversationSubject } from '#app/modules/authorization/ability';
import { activeSession } from '#app/modules/auth/session.service';
import { HttpError } from '#app/shared/http-error';
import { createSocketEventBatch } from '#app/socket/mongoTransport';
import { userRoom } from '#app/socket/conversationRooms';
import { markAsSeenService } from '#app/modules/conversations/conversation.service';
import { isDuplicateKey } from '#app/libs/mongoErrors';

const objectId = (id: EntityId) => new mongoose.Types.ObjectId(String(id));

export const getMessageReceipts = async (
  conversationId: EntityId,
  messageIds: EntityId[],
  session?: ClientSession,
): Promise<MessageReceiptSummary[]> => {
  if (!messageIds.length) return [];
  const rows = await MessageReceipt.aggregate<{
    _id: mongoose.Types.ObjectId;
    deliveredTo: mongoose.Types.ObjectId[];
    readBy: (mongoose.Types.ObjectId | null)[];
  }>([
    {
      $match: {
        conversationId: objectId(conversationId),
        messageId: { $in: messageIds.map(objectId) },
      },
    },
    {
      $group: {
        _id: '$messageId',
        deliveredTo: { $addToSet: '$userId' },
        readBy: {
          $addToSet: { $cond: [{ $ne: [{ $ifNull: ['$readAt', null] }, null] }, '$userId', null] },
        },
      },
    },
  ]).session(session ?? null);
  const summaries = new Map(
    rows.map((row) => [
      String(row._id),
      {
        messageId: String(row._id),
        deliveredTo: row.deliveredTo.map(String),
        readBy: row.readBy.filter((id) => id !== null).map(String),
      },
    ]),
  );
  return messageIds.map(
    (id) => summaries.get(String(id)) ?? { messageId: String(id), deliveredTo: [], readBy: [] },
  );
};

export const withMessageReceipts = async <T extends { _id: EntityId; conversationId: EntityId }>(
  messages: T[],
): Promise<(T & { receipts?: MessageReceiptSummary })[]> => {
  if (!messages.length) return [];
  const receipts = await getMessageReceipts(
    messages[0].conversationId,
    messages.map(({ _id }) => _id),
  );
  const byId = new Map(receipts.map((receipt) => [receipt.messageId, receipt]));
  return messages.map((message) => ({ ...message, receipts: byId.get(String(message._id)) }));
};

export const acknowledgeMessages = async (
  conversationId: EntityId,
  userId: EntityId,
  sessionId: string,
  { deliveredIds, readIds }: AcknowledgeMessagesInput,
) => {
  if (!(await activeSession(userId, sessionId))) throw new HttpError(403, 'Invalid token');
  const ids = [...new Set([...deliveredIds, ...readIds])];
  const reads = new Set(readIds);
  const save = () =>
    mongoose.connection.transaction(
      async (session) => {
        const conversation = await Conversation.findOne({
          _id: conversationId,
          'participants.userId': userId,
        }).session(session);
        if (!conversation) throw new HttpError(404, 'Conversation not found');
        assertAllowed({ id: userId }, 'read', conversationSubject(conversation));
        const messages = await Message.find({ _id: { $in: ids }, conversationId })
          .select('_id')
          .session(session)
          .lean();
        if (messages.length !== ids.length)
          throw new HttpError(404, 'Message not found in this conversation');
        const now = new Date();
        const result = await MessageReceipt.bulkWrite(
          ids.map((id) => ({
            updateOne: {
              filter: { conversationId, messageId: id, userId, sessionId },
              update: {
                $setOnInsert: { deliveredAt: now },
                ...(reads.has(id) && { $min: { readAt: now } }),
              },
              upsert: true,
            },
          })),
          { session },
        );
        const receipts = await getMessageReceipts(conversationId, ids, session);
        if (result.upsertedCount || result.modifiedCount) {
          // Share the membership write conflict only when a receipt actually changes.
          await Conversation.updateOne(
            { _id: conversationId },
            { $inc: { receiptVersion: 1 } },
            { session, timestamps: false },
          );
          const { documents, emitter } = createSocketEventBatch();
          emitter
            .to(conversation.participants.map(({ userId }) => userRoom(userId)))
            .emit('message-receipts', { conversationId: String(conversationId), receipts });
          const db = mongoose.connection.db;
          if (!db) throw new Error('Database unavailable');
          await db.collection('socket_events').insertMany(documents, { session });
        }
        return {
          receipts,
          latestRead: reads.has(conversation.lastMessage?._id ?? '')
            ? conversation.lastMessage?._id
            : undefined,
        };
      },
      { writeConcern: { w: 'majority' }, maxCommitTimeMS: 3000 },
    );
  const result = await save().catch((error) => {
    if (!isDuplicateKey(error)) throw error;
    return save();
  });
  // This operation is idempotent and also runs after a replay, recovering interrupted unread updates.
  const seen = result.latestRead
    ? await markAsSeenService(conversationId, userId, result.latestRead)
    : undefined;
  return {
    conversationId: String(conversationId),
    receipts: result.receipts,
    ...(seen && 'lastMessageId' in seen && { readReceipt: seen }),
  };
};
