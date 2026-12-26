import { subject } from '@casl/ability';
import { assertAllowed } from '#app/modules/authorization/ability';
import type { ClientSession } from 'mongoose';
import type { EntityId } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import { getSortedIds } from '#app/shared/identifiers';
import { HttpError } from '#app/shared/http-error';

export const requireDirectFriendship = async (
  senderId: EntityId,
  recipientId: EntityId,
  session?: ClientSession,
  lockForDelivery = false,
) => {
  const sender = senderId.toString();
  const recipient = recipientId.toString();
  if (sender === recipient) throw new HttpError(400, 'Cannot message yourself');

  const [userA, userB] = getSortedIds(sender, recipient);
  const filter = { userA, userB, status: 'accepted' } as const;
  // A scheduled send and a concurrent block must write the same friendship document.
  const friendship =
    lockForDelivery && session
      ? await Friend.findOneAndUpdate(
          filter,
          { $inc: { messageDeliveryVersion: 1 } },
          { session, timestamps: false },
        )
          .select('_id')
          .lean()
      : await Friend.exists(filter).session(session ?? null);
  assertAllowed(
    { id: senderId },
    'sendMessage',
    subject('Friendship', {
      memberIds: [sender, recipient],
      status: friendship ? 'accepted' : 'unavailable',
    }),
    'An active friendship is required',
  );
};

export const getOrCreateDirectConversation = async (
  senderId: EntityId,
  recipientId: EntityId,
  session?: ClientSession,
) => {
  const userIds = getSortedIds(senderId.toString(), recipientId.toString());
  const directPairKey = userIds.join(':');
  const filter = { type: 'direct', directPairKey };
  const existing = await Conversation.findOne(filter).session(session ?? null);
  if (existing) return existing;

  // Adopt an existing thread without moving or discarding its message history.
  const legacy = await Conversation.findOne({
    type: 'direct',
    directPairKey: { $exists: false },
    participants: { $size: 2 },
    'participants.userId': { $all: userIds },
  })
    .sort({ lastMessageAt: -1, updatedAt: -1, _id: -1 })
    .session(session ?? null);

  if (legacy) {
    return Conversation.findOneAndUpdate(
      { _id: legacy._id },
      { $set: { directPairKey } },
      { new: true, session, timestamps: false },
    ).orFail();
  }

  return Conversation.findOneAndUpdate(
    filter,
    {
      $setOnInsert: {
        participants: userIds.map((userId) => ({ userId })),
        lastMessageAt: new Date(),
      },
    },
    { upsert: true, new: true, session },
  ).orFail();
};

export const retryDirectPairConflict = async <T>(operation: () => Promise<T>) => {
  try {
    return await operation();
  } catch (error) {
    if (!isDuplicateKey(error) || !error.keyPattern?.directPairKey) throw error;
    return operation();
  }
};
