import type { ClientSession } from 'mongoose';
import type { EntityId } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import mongoose from 'mongoose';
import Friend from '#app/modules/friends/friend.model';
import FriendRequest from '#app/modules/friends/friend-request.model';
import User from '#app/modules/users/user.model';
import { getSortedIds } from '#app/shared/identifiers';
import { HttpError } from '#app/shared/http-error';

const friendPair = (first: EntityId, second: EntityId) => {
  const [userA, userB] = getSortedIds(first.toString(), second.toString());
  return { userA, userB };
};

const pendingRequests = ({ userA, userB }: ReturnType<typeof friendPair>) => ({
  status: 'pending',
  $or: [
    { from: userA, to: userB },
    { from: userB, to: userA },
  ],
});

export const findNonFriendIds = async (
  userId: EntityId,
  memberIds: readonly string[],
  session: ClientSession | null = null,
) => {
  const friendships = await Friend.find({
    status: 'accepted',
    $or: [
      { userA: userId, userB: { $in: memberIds } },
      { userB: userId, userA: { $in: memberIds } },
    ],
  })
    .select('userA userB -_id')
    .session(session)
    .lean();
  const ownId = String(userId);
  const friends = new Set(
    friendships.map(({ userA, userB }) =>
      String(userA) === ownId ? String(userB) : String(userA),
    ),
  );
  return memberIds.filter((id) => !friends.has(id));
};

const transact = async <T>(operation: (session: ClientSession) => Promise<T>) => {
  try {
    return await mongoose.connection.transaction(operation);
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const keys = error.keyPattern;
    if (!(keys?.pairKey || (keys?.userA && keys?.userB) || (keys?.from && keys?.to))) {
      throw error;
    }
    return mongoose.connection.transaction(operation);
  }
};

export const sendFriendRequestService = async (
  senderId: EntityId,
  to: string,
  message?: string,
) => {
  const from = senderId.toString();
  if (from === to) throw new HttpError(400, 'You cannot send a friend request to yourself');
  if (!(await User.exists({ _id: to }))) throw new HttpError(400, 'User does not exist');

  const pair = friendPair(from, to);
  return transact(async (session) => {
    const relationship = await Friend.findOne(pair).select('status').session(session).lean();
    if (relationship?.status === 'blocked')
      throw new HttpError(400, 'Unable to send friend request');
    if (relationship?.status === 'accepted') throw new HttpError(400, 'You are already friends');
    if (await FriendRequest.exists(pendingRequests(pair)).session(session)) {
      throw new HttpError(409, 'Friend request already pending');
    }

    // Serialize request, accept and block on the same pair document.
    await Friend.updateOne(
      pair,
      { $set: { requester: from, status: 'pending' } },
      { upsert: true, session },
    );
    const request = new FriendRequest({
      from,
      to,
      message,
      pairKey: `${pair.userA}:${pair.userB}`,
    });
    await request.save({ session });
    return {
      _id: request._id,
      from: request.from,
      to: request.to,
      message: request.message,
      status: request.status,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  });
};

const loadPendingRequest = (id: EntityId, session: ClientSession) =>
  FriendRequest.findOne({ _id: id, status: 'pending' }).session(session).lean();

const loadRequester = async (id: EntityId, session: ClientSession) => {
  const user = await User.findById(id).select('_id displayName avatarUrl').session(session).lean();
  if (!user) throw new HttpError(404, 'Friend request sender not found');
  return user;
};

export const acceptFriendRequestService = async (requestId: EntityId, recipientId: EntityId) => {
  const userId = recipientId.toString();
  return transact(async (session) => {
    const request = await loadPendingRequest(requestId, session);
    if (!request) {
      const accepted = await Friend.findOne({
        acceptedRequestId: requestId,
        status: 'accepted',
        requester: { $ne: recipientId },
        $or: [{ userA: recipientId }, { userB: recipientId }],
      })
        .select('requester')
        .session(session)
        .lean();
      if (!accepted) throw new HttpError(404, 'Friend request not found');
      return loadRequester(accepted.requester, session);
    }
    if (request.to.toString() !== userId) {
      throw new HttpError(403, 'You are not authorized to accept this request');
    }

    const pair = friendPair(request.from, userId);
    const relationship = await Friend.findOne(pair).select('status').session(session).lean();
    if (relationship?.status === 'blocked') throw new HttpError(400, 'Unable to accept request');

    const requester = await loadRequester(request.from, session);

    await Friend.updateOne(
      pair,
      {
        $set: { requester: request.from, status: 'accepted', acceptedRequestId: request._id },
        $unset: { blockedBy: 1 },
      },
      { upsert: true, session },
    );
    await FriendRequest.deleteMany(pendingRequests(pair), { session });
    return requester;
  });
};

export const declineFriendRequestService = (requestId: EntityId, recipientId: EntityId) =>
  transact(async (session) => {
    const request = await loadPendingRequest(requestId, session);
    if (!request) throw new HttpError(404, 'Friend request not found');
    if (!request.to.equals(recipientId))
      throw new HttpError(403, 'You are not authorized to decline this request');

    const pair = friendPair(request.from, request.to);
    await FriendRequest.deleteOne({ _id: request._id }, { session });
    if (!(await FriendRequest.exists(pendingRequests(pair)).session(session))) {
      await Friend.deleteOne({ ...pair, status: 'pending' }, { session });
    }
    return request.from;
  });

export const blockUserService = (userId: EntityId, blockedUserId: string) => {
  if (userId.toString() === blockedUserId) throw new HttpError(400, 'Cannot block yourself');
  const pair = friendPair(userId, blockedUserId);
  return transact(async (session) => {
    const relationship = await Friend.findOne(pair)
      .select('status blockedBy')
      .session(session)
      .lean();
    if (relationship?.status === 'blocked' && relationship.blockedBy?.equals(userId)) {
      throw new HttpError(400, 'You already blocked this user');
    }
    await Friend.updateOne(
      pair,
      {
        $set: { status: 'blocked', requester: userId, blockedBy: userId },
        $unset: { acceptedRequestId: 1 },
      },
      { upsert: true, session },
    );
    await FriendRequest.deleteMany(pendingRequests(pair), { session });
  });
};
