import Conversation from '#app/models/Conversation';
import Message from '#app/models/Message';
import { io } from '#app/socket/index';
import { emitToConversationParticipants } from '#app/socket/conversationRooms';
import { HttpError } from '#app/services/auth.service';
import {
  formatLastMessage,
  normalizeUnreadCounts,
  withReplyPreviews,
} from '#app/utils/messageHelper';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from '#app/services/direct-conversation.service';

export const createConversationService = async (userId, data) => {
  const { type, name, memberIds } = data;

  // Delete duplicate IDs and remove the user's own ID
  const validMemberIds = [...new Set(memberIds.map((id) => id.toString()))].filter(
    (id) => id !== userId.toString(),
  );

  let conversation;

  if (type === 'direct') {
    if (validMemberIds.length !== 1) {
      throw new HttpError(400, 'A direct conversation requires exactly one other member');
    }
    const [participantId] = validMemberIds;
    await requireDirectFriendship(userId, participantId);
    conversation = await retryDirectPairConflict(() =>
      getOrCreateDirectConversation(userId, participantId),
    );
  } else if (type === 'group') {
    if (validMemberIds.length < 2) {
      throw new HttpError(400, 'Group must have at least two members');
    }

    conversation = new Conversation({
      type: 'group',
      participants: [{ userId }, ...validMemberIds.map((id) => ({ userId: id }))],
      group: {
        name,
        createdBy: userId,
        ownerId: userId,
      },
      lastMessageAt: new Date(),
    });

    await conversation.save();
  }

  await conversation.populate(sidebarParticipants);

  return conversation;
};

const sidebarFields =
  'type group participants lastMessage lastMessageAt messageSequence seenBy createdAt updatedAt +directPairKey';
const sidebarParticipants = {
  path: 'participants.userId',
  select: 'displayName avatarUrl username',
  transform: (user, id) => user ?? { _id: id },
};

export const formatSidebarConversation = ({ directPairKey, ...conversation }) => {
  const participants = conversation.participants.map(({ userId, joinedAt }) => ({
    _id: userId._id,
    displayName: userId.displayName ?? '',
    username: userId.username,
    avatarUrl: userId.avatarUrl ?? null,
    joinedAt,
  }));
  const lastMessage = conversation.lastMessage;
  const sender = lastMessage && participants.find(({ _id }) => _id.equals(lastMessage.senderId));

  return {
    ...conversation,
    ...(conversation.group && {
      group: {
        ...conversation.group,
        ownerId: conversation.group.ownerId ?? conversation.group.createdBy,
      },
    }),
    ...(conversation.type === 'direct' && { isPrimaryDirect: !!directPairKey }),
    lastMessage: lastMessage
      ? formatLastMessage({ ...lastMessage, senderId: sender ?? lastMessage.senderId })
      : null,
    unreadCounts: normalizeUnreadCounts(conversation.unreadCounts),
    participants,
  };
};

export const getConversationsService = async (userId, limit, cursor) => {
  const filter = {
    'participants.userId': userId,
    $and: [{ $or: [{ type: 'group' }, { 'participants.1': { $exists: true } }] }],
  };
  const findPage = (conditions, count) =>
    Conversation.find({ ...filter, ...conditions })
      .select(`${sidebarFields} unreadCounts.${userId}`)
      .sort({ lastMessageAt: -1, _id: -1 })
      .limit(count)
      .lean();

  const count = limit + 1;
  let page;
  if (cursor) {
    const [lastMessageAt, id] = cursor;
    const sameTime = { lastMessageAt, _id: { $lt: id } };
    if (lastMessageAt) {
      page = await findPage(
        {
          lastMessageAt: { $lte: lastMessageAt },
          $or: [{ lastMessageAt: { $lt: lastMessageAt } }, sameTime],
        },
        count,
      );
      // MongoDB date comparisons exclude null. Fetch the legacy tail only at the boundary.
      if (page.length < count) {
        page.push(...(await findPage({ lastMessageAt: null }, count - page.length)));
      }
    } else {
      page = await findPage(sameTime, count);
    }
  } else {
    page = await findPage({}, count);
  }

  const hasMore = page.length > limit;
  if (hasMore) page.pop();
  await Conversation.populate(page, { ...sidebarParticipants, options: { lean: true } });
  const last = page.at(-1);
  return {
    conversations: page.map(formatSidebarConversation),
    nextCursor: hasMore ? `${last.lastMessageAt?.toISOString() ?? 'null'}~${last._id}` : null,
  };
};

export const getConversationService = async (userId, conversationId) => {
  const conversation = await Conversation.findOne({
    _id: conversationId,
    'participants.userId': userId,
  })
    .select(`${sidebarFields} unreadCounts.${userId}`)
    .populate(sidebarParticipants)
    .lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found');
  return formatSidebarConversation(conversation);
};

export const requireConversationMember = async (conversationId, userId) => {
  const isParticipant = await Conversation.exists({
    _id: conversationId,
    'participants.userId': userId,
  });

  if (!isParticipant) {
    throw new HttpError(403, 'Access denied: You are not a participant');
  }
};

const messageSender = {
  path: 'senderId',
  select: 'displayName avatarUrl',
  options: { lean: true },
  transform: (user, id) => user ?? { _id: id },
};

const formatMessage = ({ senderId: user, ...message }) => {
  const senderId = user?._id?.toString() ?? '';
  return {
    ...message,
    senderId,
    sender: {
      _id: senderId,
      displayName: user?.displayName ?? null,
      avatarUrl: user?.avatarUrl ?? null,
    },
  };
};

const findMessages = (query, order, limit) =>
  Message.find(query).sort({ sequence: order, _id: order }).limit(limit).lean();

const messagesBefore = ({ _id, sequence }) =>
  sequence == null
    ? { sequence: null, _id: { $lt: _id } }
    : { $or: [{ sequence: { $lt: sequence } }, { sequence: null }] };

const messagesAfter = ({ _id, sequence }) =>
  sequence == null
    ? { $or: [{ sequence: { $gt: 0 } }, { sequence: null, _id: { $gt: _id } }] }
    : { sequence: { $gt: sequence } };

const getMessageAnchor = async (conversationId, messageId, fields) => {
  const anchor = await Message.findOne({ conversationId, _id: messageId }).select(fields).lean();
  if (!anchor) throw new HttpError(404, 'Message not found in this conversation');
  return anchor;
};

const formatMessages = async (messages) => {
  await Message.populate(messages, messageSender);
  return (await withReplyPreviews(messages)).map(formatMessage);
};

export const getMessagesService = async (conversationId, limit, cursor, userId) => {
  await requireConversationMember(conversationId, userId);

  const query = { conversationId };

  if (cursor) {
    Object.assign(
      query,
      messagesBefore(await getMessageAnchor(conversationId, cursor, 'sequence')),
    );
  }

  const messages = await findMessages(query, -1, limit + 1);

  let nextCursor = null;

  if (messages.length > limit) {
    messages.pop();
    const lastMessage = messages[messages.length - 1];
    nextCursor = lastMessage._id;
  }

  return { messages: await formatMessages(messages.reverse()), nextCursor };
};

const searchPageSize = 20;
const contextRadius = 12;

export const searchMessagesService = async (conversationId, userId, { q, cursor }) => {
  await requireConversationMember(conversationId, userId);
  const words = q
    .normalize('NFC')
    .match(/[\p{L}\p{N}\p{M}]+/gu)
    .join(' ');
  const query = {
    conversationId,
    deletedAt: null,
    $text: { $search: `"${words}"` },
    ...(cursor && messagesBefore(await getMessageAnchor(conversationId, cursor, 'sequence'))),
  };
  const messages = await findMessages(query, -1, searchPageSize + 1)
    .maxTimeMS(3000)
    .catch((error) => {
      if (error.code === 50)
        throw new HttpError(503, 'Search took too long. Try a more specific phrase.');
      throw error;
    });
  const hasMore = messages.length > searchPageSize;
  if (hasMore) messages.pop();
  return {
    messages: await formatMessages(messages),
    nextCursor: hasMore ? messages.at(-1)._id : null,
  };
};

export const getMessageContextService = async (conversationId, messageId, userId) => {
  await requireConversationMember(conversationId, userId);
  const anchor = await getMessageAnchor(conversationId, messageId);
  const [older, newer] = await Promise.all([
    findMessages({ conversationId, ...messagesBefore(anchor) }, -1, contextRadius),
    findMessages({ conversationId, ...messagesAfter(anchor) }, 1, contextRadius),
  ]);
  return {
    anchorId: anchor._id,
    messages: await formatMessages([...older.reverse(), anchor, ...newer]),
  };
};

export const markAsSeenService = async (conversationId, userId, lastMessageId) => {
  const fields = 'participants.userId lastMessage._id messageSequence seenBy unreadCounts';
  const conversation = await Conversation.findById(conversationId).select(fields).lean();

  if (!conversation) {
    throw new HttpError(404, 'Conversation not found');
  }

  // Security check: ensure the user is actually a participant
  const isParticipant = conversation.participants?.some(
    (p) => p.userId.toString() === userId.toString(),
  );
  if (!isParticipant) {
    throw new HttpError(403, 'Access denied: You are not a participant');
  }

  const currentMessageId = conversation.lastMessage?._id;
  if (!currentMessageId) {
    return { message: 'No message to be seen' };
  }

  if (lastMessageId && lastMessageId !== currentMessageId) {
    return { message: 'A newer message is available' };
  }

  const readerId = userId.toString();
  const unreadPath = `unreadCounts.${readerId}`;
  const updated = await Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      'participants.userId': userId,
      'lastMessage._id': currentMessageId,
      $or: [{ seenBy: { $ne: userId } }, { [unreadPath]: { $gt: 0 } }],
    },
    {
      $addToSet: { seenBy: userId },
      $set: {
        [unreadPath]: 0,
        'participants.$.lastReadSequence': conversation.messageSequence ?? 0,
      },
    },
    { new: true },
  )
    .select(fields)
    .lean();

  const current =
    updated ??
    (await Conversation.findOne({
      _id: conversationId,
      'participants.userId': userId,
      'lastMessage._id': currentMessageId,
    })
      .select(fields)
      .lean());
  if (!current) {
    return { message: 'A newer message is available' };
  }

  const receipt = {
    conversationId,
    lastMessageId: currentMessageId,
    unreadCounts: normalizeUnreadCounts(current.unreadCounts),
    seenBy: (current.seenBy ?? []).map(String),
  };
  if (updated) emitToConversationParticipants(io, updated, 'read-message', receipt);

  return {
    ...receipt,
    message: 'Marked as seen',
    myUnreadCount: receipt.unreadCounts[readerId] ?? 0,
  };
};
