import type { EntityId } from '#app/types/database';
import Message from '#app/modules/messages/message.model';
import Conversation from '#app/modules/conversations/conversation.model';
import ConversationChange from '#app/modules/sync/conversation-change.model';
import {
  getConversationService,
  requireConversationMember,
} from '#app/modules/conversations/conversation.service';
import { formatMessages, getMessagesService } from '#app/modules/messages/message-query.service';
import { getMessageReceipts } from '#app/modules/messages/message-receipt.service';
import { HttpError } from '#app/shared/http-error';

const pageSize = 100;
const cursorFor = (id: EntityId, version: number) => `v1:${id}:${version}`;

export const syncConversation = async (
  conversationId: string,
  userId: EntityId,
  cursor?: string,
) => {
  const current = await Conversation.findOne({
    _id: conversationId,
    'participants.userId': userId,
  })
    .select('_id +syncVersion')
    .maxTimeMS(3000)
    .lean();
  if (!current) throw new HttpError(404, 'Conversation not found');
  const through = current.syncVersion ?? 0;
  let after: number | undefined;
  if (cursor) {
    const [version, id, raw, ...extra] = cursor.split(':');
    after = Number(raw);
    if (
      version !== 'v1' ||
      extra.length ||
      id !== conversationId ||
      !Number.isSafeInteger(after) ||
      after < 0
    )
      throw new HttpError(400, 'Invalid sync cursor');
  }

  const snapshot = async () => {
    // The checkpoint is captured before loading data. Concurrent writes are replayed next time.
    const page = await getMessagesService(conversationId, 50, undefined, userId);
    const conversation = await getConversationService(userId, conversationId);
    return {
      mode: 'snapshot' as const,
      cursor: cursorFor(conversationId, through),
      hasMore: false,
      conversation,
      messages: page.messages,
      updates: [],
      receipts: [],
      nextHistoryCursor: page.nextCursor,
      stateChanged: true,
    };
  };
  if (after === undefined || after > through) return snapshot();
  const changes = await ConversationChange.find({
    conversationId,
    version: { $gt: after, $lte: through },
    expiresAt: { $gt: new Date() },
  })
    .sort({ version: 1 })
    .limit(pageSize + 1)
    .maxTimeMS(3000)
    .lean();
  if (
    (after < through && !changes.length) ||
    changes.some((item, index) => item.version !== after! + index + 1) ||
    (changes.length <= pageSize && after < through && (changes.at(-1)?.version ?? after) < through)
  )
    return snapshot();

  const page = changes.slice(0, pageSize);
  const created = new Set(
    page.filter(({ kind }) => kind === 'created').map(({ messageId }) => String(messageId)),
  );
  const updated = new Set(
    page.filter(({ kind }) => kind === 'updated').map(({ messageId }) => String(messageId)),
  );
  const ids = [...new Set([...created, ...updated])];
  const records = ids.length
    ? await Message.find({ conversationId, _id: { $in: ids } })
        .sort({ sequence: 1, _id: 1 })
        .maxTimeMS(3000)
        .lean()
    : [];
  const messages = await formatMessages(records);
  const receiptIds = page
    .filter(({ kind }) => kind === 'receipt')
    .flatMap(({ messageId }) => (messageId ? [messageId] : []));
  const receipts = await getMessageReceipts(conversationId, receiptIds);
  const conversation = await getConversationService(userId, conversationId);
  await requireConversationMember(conversationId, userId);
  return {
    mode: 'delta' as const,
    cursor: cursorFor(conversationId, page.at(-1)?.version ?? through),
    hasMore: changes.length > pageSize,
    conversation,
    messages: messages.filter(({ _id }) => created.has(String(_id))),
    updates: messages.filter(({ _id }) => updated.has(String(_id)) && !created.has(String(_id))),
    receipts,
    stateChanged: page.some(({ kind }) => kind === 'state'),
  };
};
