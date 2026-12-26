import type { ClientSession } from 'mongoose';
import type { EntityId } from '#app/types/database';
import Conversation from '#app/modules/conversations/conversation.model';
import ConversationChange from '#app/modules/sync/conversation-change.model';

export const recordConversationChange = async (
  conversationId: EntityId,
  kind: 'created' | 'updated' | 'receipt' | 'state' | 'read',
  session: ClientSession,
  messageIds: EntityId[] = [],
) => {
  const ids = [...new Set(messageIds.map(String))];
  const count = Math.max(1, ids.length);
  const conversation = await Conversation.findOneAndUpdate(
    { _id: conversationId },
    { $inc: { syncVersion: count } },
    { new: true, session, timestamps: false },
  )
    .select('_id +syncVersion')
    .lean()
    .orFail();
  const end = conversation.syncVersion ?? 0;
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await ConversationChange.insertMany(
    Array.from({ length: count }, (_, index) => ({
      conversationId,
      kind,
      version: end - count + index + 1,
      ...(ids[index] && { messageId: ids[index] }),
      expiresAt,
    })),
    { session },
  );
};
