import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import { io } from '../socket/index.js';
import { HttpError } from './auth.service.js';
import { formatLastMessage, normalizeUnreadCounts } from '../utils/messageHelper.js';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from './direct-conversation.service.js';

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
      },
      lastMessageAt: new Date(),
    });

    await conversation.save();
  }

  await conversation.populate([
    {
      path: 'participants.userId',
      select: 'displayName avatarUrl',
    },
    {
      path: 'seenBy',
      select: 'displayName avatarUrl',
    },
    {
      path: 'lastMessage.senderId',
      select: 'displayName avatarUrl',
    },
  ]);

  return conversation;
};

export const getConversationsService = async (userId) => {
  const conversations = await Conversation.find({
    'participants.userId': userId,
  })
    .select('+directPairKey')
    .sort({ lastMessageAt: -1, updatedAt: -1 })
    .populate([
      {
        path: 'participants.userId',
        select: 'displayName avatarUrl',
      },
      {
        path: 'lastMessage.senderId',
        select: 'displayName avatarUrl',
      },
      {
        path: 'seenBy',
        select: 'displayName avatarUrl',
      },
    ])
    .lean();

  const validConversations = conversations.filter((convo) => {
    if (convo.type === 'group' && (!convo.participants || convo.participants.length <= 1)) {
      return false;
    }
    return true;
  });

  const formatted = validConversations.map(({ directPairKey, ...convo }) => {
    const participants = (convo.participants || []).map((p) => ({
      _id: p.userId?._id,
      displayName: p.userId?.displayName ?? null,
      avatarUrl: p.userId?.avatarUrl,
      joinedAt: p.joinedAt,
    }));

    return {
      ...convo,
      ...(convo.type === 'direct' && { isPrimaryDirect: !!directPairKey }),
      lastMessage: convo.lastMessage && {
        ...convo.lastMessage,
        ...formatLastMessage(convo.lastMessage),
      },
      unreadCounts: normalizeUnreadCounts(convo.unreadCounts),
      participants,
    };
  });

  return formatted;
};

export const getMessagesService = async (conversationId, limit, cursor, userId) => {
  const isParticipant = await Conversation.exists({
    _id: conversationId,
    'participants.userId': userId,
  });

  if (!isParticipant) {
    throw new HttpError(403, 'Access denied: You are not a participant');
  }

  const query = { conversationId };

  if (cursor) {
    query._id = { $lt: cursor };
  }

  let messages = await Message.find(query)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .populate('senderId', 'displayName avatarUrl')
    .lean();

  let nextCursor = null;

  if (messages.length > limit) {
    messages.pop();
    const lastMessage = messages[messages.length - 1];
    nextCursor = lastMessage._id;
  }

  messages = messages.reverse();

  const formatted = messages.map((m) => ({
    ...m,
    senderId: m.senderId?._id?.toString() ?? m.senderId?.toString(),
    sender: {
      _id: m.senderId?._id?.toString() ?? m.senderId?.toString(),
      displayName: m.senderId?.displayName ?? null,
      avatarUrl: m.senderId?.avatarUrl ?? null,
    },
  }));

  return { messages: formatted, nextCursor };
};

export const markAsSeenService = async (conversationId, userId, lastMessageId) => {
  const fields = 'participants.userId lastMessage._id seenBy unreadCounts';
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
      $set: { [unreadPath]: 0 },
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
  if (updated) io.to(conversationId).emit('read-message', receipt);

  return {
    ...receipt,
    message: 'Marked as seen',
    myUnreadCount: receipt.unreadCounts[readerId] ?? 0,
  };
};

export const getUserConversationsForSocketIOService = async (userId) => {
  try {
    const conversations = await Conversation.find({ 'participants.userId': userId }, { _id: 1 });
    return conversations.map((c) => c._id.toString());
  } catch (error) {
    console.error('Error getting conversations for socket io', error);
    return [];
  }
};
