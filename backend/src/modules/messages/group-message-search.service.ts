import type { FilterQuery } from 'mongoose';
import type { EntityId, MessageRecord } from '#app/types/database';
import type {
  GroupMessageSearchPage,
  GroupMessageSearchQuery,
} from '#app/modules/messages/dto/message-query.dto';
import { loadGroupSearchScope } from '#app/modules/channels/channel.service';
import Message from '#app/modules/messages/message.model';
import User from '#app/modules/users/user.model';
import {
  handleSearchTimeout,
  messageSearchTerms,
  searchPageSize,
} from '#app/modules/messages/message-query.service';

const searchTimeoutMs = 3000;
const parallelSearches = 4;
const previewLength = 240;

const searchFilters = ({
  q,
  cursor,
  senderId,
  from,
  until,
  hasAttachment,
}: GroupMessageSearchQuery) => {
  const filters: FilterQuery<MessageRecord> = {
    deletedAt: null,
    $text: { $search: `"${messageSearchTerms(q)}"` },
    ...(senderId && { senderId }),
    ...(hasAttachment && { 'attachment._id': { $exists: true } }),
  };
  if (from || until) {
    filters.createdAt = {
      ...(from && { $gte: from }),
      ...(until && { $lt: until }),
    };
  }
  if (cursor) {
    const [createdAt, id] = cursor;
    filters.$or = [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: id } }];
  }
  return filters;
};

const buildPreview = (
  content: string | null | undefined,
  attachmentName: string | undefined,
  phrase: string,
) => {
  const text = content?.trim() || attachmentName || '';
  const matchAt = text.toLowerCase().indexOf(phrase.toLowerCase());
  const start = Math.max(0, matchAt - 64);
  const end = start + previewLength;
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
};

export const searchGroupMessagesService = async (
  groupId: EntityId,
  userId: EntityId,
  query: GroupMessageSearchQuery,
): Promise<GroupMessageSearchPage> => {
  const deadline = Date.now() + searchTimeoutMs;
  const conversationIds = [
    ...(await loadGroupSearchScope(groupId, userId).catch(handleSearchTimeout)).keys(),
  ];
  const filters = searchFilters(query);
  const candidates: Pick<
    MessageRecord,
    '_id' | 'conversationId' | 'senderId' | 'createdAt' | 'content' | 'attachment'
  >[] = [];

  for (let start = 0; start < conversationIds.length; start += parallelSearches) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) handleSearchTimeout({ code: 50 });
    const batch = await Promise.all(
      conversationIds.slice(start, start + parallelSearches).map((conversationId) =>
        // The compound text index requires one conversationId equality per query.
        Message.find({ ...filters, conversationId })
          .select('conversationId senderId createdAt content attachment.name')
          .sort({ createdAt: -1, _id: -1 })
          .limit(searchPageSize + 1)
          .maxTimeMS(remaining)
          .lean()
          .catch(handleSearchTimeout),
      ),
    );
    candidates.push(...batch.flat());
  }

  const senders = [...new Set(candidates.map(({ senderId }) => String(senderId)))];
  const users = senders.length
    ? await User.find({ _id: { $in: senders } })
        .select('displayName')
        .maxTimeMS(1000)
        .lean()
        .catch(handleSearchTimeout)
    : [];
  const names = new Map(users.map(({ _id, displayName }) => [String(_id), displayName]));
  // Read current access after all message and sender reads, before returning any snippets.
  const currentScope = await loadGroupSearchScope(groupId, userId).catch(handleSearchTimeout);
  const visible = candidates
    .filter(({ conversationId }) => currentScope.has(String(conversationId)))
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || (String(a._id) < String(b._id) ? 1 : -1),
    );
  const page = visible.slice(0, searchPageSize);
  const last = page.at(-1);
  const phrase = messageSearchTerms(query.q);
  return {
    conversationIds: [...currentScope.keys()],
    items: page.map(({ _id, conversationId, createdAt, senderId, content, attachment }) => ({
      id: String(_id),
      conversationId: String(conversationId),
      channelName: currentScope.get(String(conversationId)) ?? 'Channel',
      isGeneral: String(conversationId) === String(groupId),
      createdAt,
      senderName: names.get(String(senderId)) ?? null,
      preview: buildPreview(content, attachment?.name, phrase),
    })),
    nextCursor:
      last && visible.length > searchPageSize
        ? `${last.createdAt.toISOString()}~${last._id}`
        : null,
  };
};
