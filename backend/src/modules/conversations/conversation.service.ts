import mongoose from 'mongoose';
import { recordConversationChange } from '#app/modules/sync/conversation-change.service';
import {
  assertAllowed,
  conversationSubject,
  memberScope,
} from '#app/modules/authorization/ability';
import type { FilterQuery } from 'mongoose';
import type { CreateConversationInput } from '#app/modules/conversations/dto/conversation.dto';
import type { ConversationRecord, EntityId, PublicUser } from '#app/types/database';
import Conversation from '#app/modules/conversations/conversation.model';
import { io } from '#app/socket/index';
import { emitToConversationParticipants } from '#app/socket/conversationRooms';
import { HttpError } from '#app/shared/http-error';
import {
  formatLastMessage,
  normalizeUnreadCounts,
} from '#app/modules/messages/message-presentation';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
  retryDirectPairConflict,
} from '#app/modules/conversations/direct-conversation.service';

type SidebarConversation = Omit<ConversationRecord, 'participants' | 'unreadCounts'> & {
  participants: { userId: PublicUser; joinedAt?: Date | null }[];
  unreadCounts?: Map<string, number> | Record<string, number> | null;
};

export const createConversationService = async (
  userId: EntityId,
  data: CreateConversationInput,
) => {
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
  } else {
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
  'type group channel.groupId channel.visibility participants lastMessage lastMessageAt messageSequence seenBy createdAt updatedAt +directPairKey';
const sidebarParticipants = {
  path: 'participants.userId',
  select: 'displayName avatarUrl username',
  transform: (user: PublicUser | null, id: EntityId) => user ?? { _id: id },
};

export const formatSidebarConversation = ({
  directPairKey,
  ...conversation
}: SidebarConversation) => {
  const participants = conversation.participants.map(({ userId, joinedAt }) => ({
    _id: userId._id,
    displayName: 'displayName' in userId ? (userId.displayName ?? '') : '',
    username: 'username' in userId ? userId.username : undefined,
    avatarUrl: 'avatarUrl' in userId ? (userId.avatarUrl ?? null) : null,
    joinedAt,
  }));
  const lastMessage = conversation.lastMessage;
  const sender =
    lastMessage && participants.find(({ _id }) => _id.equals(lastMessage.senderId ?? undefined));

  return {
    ...conversation,
    ...(conversation.channel && {
      channel: {
        groupId: conversation.channel.groupId,
        visibility: conversation.channel.visibility,
      },
    }),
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

export const getConversationsService = async (
  userId: EntityId,
  limit: number,
  cursor?: [Date | null, string],
) => {
  const filter = {
    ...memberScope(userId),
    'channel.groupId': { $exists: false },
    $and: [{ $or: [{ type: 'group' }, { 'participants.1': { $exists: true } }] }],
  };
  const findPage = (conditions: FilterQuery<ConversationRecord>, count: number) =>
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
    nextCursor:
      hasMore && last ? `${last.lastMessageAt?.toISOString() ?? 'null'}~${last._id}` : null,
  };
};

export const getConversationService = async (userId: EntityId, conversationId: EntityId) => {
  const conversation = await Conversation.findOne({
    _id: conversationId,
    ...memberScope(userId),
  })
    .select(`${sidebarFields} unreadCounts.${userId}`)
    .populate(sidebarParticipants)
    .lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found');
  return formatSidebarConversation(conversation);
};

export const requireConversationMember = async (conversationId: EntityId, userId: EntityId) => {
  const conversation = await Conversation.findOne({ _id: conversationId, ...memberScope(userId) })
    .select('type participants group channel')
    .lean();

  if (!conversation) {
    throw new HttpError(403, 'Access denied: You are not a participant');
  }
  assertAllowed({ id: userId }, 'read', conversationSubject(conversation));
};

export const markAsSeenService = async (
  conversationId: EntityId,
  userId: EntityId,
  lastMessageId?: string,
) => {
  const outcome = await mongoose.connection.transaction(
    async (session) => {
      const fields =
        'participants.userId channel.groupId lastMessage._id messageSequence seenBy unreadCounts';
      const conversation = await Conversation.findById(conversationId)
        .select(fields)
        .session(session)
        .lean();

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
          ...memberScope(userId),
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
        .session(session)
        .lean();

      const current =
        updated ??
        (await Conversation.findOne({
          _id: conversationId,
          ...memberScope(userId),
          'lastMessage._id': currentMessageId,
        })
          .select(fields)
          .session(session)
          .lean());
      if (!current) {
        return { message: 'A newer message is available' };
      }

      const receipt = {
        conversationId: String(conversationId),
        lastMessageId: currentMessageId,
        ...(current.channel && {
          channelGroupId: String(current.channel.groupId),
          messageSequence: current.messageSequence ?? 0,
        }),
        unreadCounts: normalizeUnreadCounts(current.unreadCounts),
        seenBy: (current.seenBy ?? []).map(String),
      };
      if (updated) await recordConversationChange(conversationId, 'read', session);

      return {
        value: {
          ...receipt,
          message: 'Marked as seen',
          myUnreadCount: receipt.unreadCounts[readerId] ?? 0,
        },
        publish: updated ? receipt : undefined,
        conversation: current,
      };
    },
    { writeConcern: { w: 'majority' } },
  );
  if ('value' in outcome) {
    if (outcome.publish)
      emitToConversationParticipants(io, outcome.conversation, 'read-message', outcome.publish);
    return outcome.value;
  }
  return outcome;
};
