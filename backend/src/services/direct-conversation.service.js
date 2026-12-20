import Conversation from '#app/models/Conversation';
import Friend from '#app/models/Friend';
import { getSortedIds } from '#app/utils/messageHelper';
import { HttpError } from '#app/services/auth.service';

export const requireDirectFriendship = async (senderId, recipientId, session) => {
  const sender = senderId.toString();
  const recipient = recipientId.toString();
  if (sender === recipient) throw new HttpError(400, 'Cannot message yourself');

  const [userA, userB] = getSortedIds(sender, recipient);
  const friendship = await Friend.exists({ userA, userB, status: 'accepted' }).session(
    session ?? null,
  );
  if (!friendship) throw new HttpError(403, 'An active friendship is required');
};

export const getOrCreateDirectConversation = async (senderId, recipientId, session) => {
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
    );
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
  );
};

export const retryDirectPairConflict = async (operation) => {
  try {
    return await operation();
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.directPairKey) throw error;
    return operation();
  }
};
