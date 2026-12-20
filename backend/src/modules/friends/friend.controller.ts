import { friendRequestSchema } from '#app/modules/friends/dto/friend.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response } from 'express';
import type { EntityId } from '#app/types/database';
import FriendRequest from '#app/modules/friends/friend-request.model';
import Friend from '#app/modules/friends/friend.model';
import { getSortedIds } from '#app/shared/identifiers';
import { objectIdSchema } from '#app/shared/identifiers';
import { io } from '#app/socket/index';
import { userRoom } from '#app/socket/conversationRooms';
import {
  acceptFriendRequestService,
  blockUserService,
  declineFriendRequestService,
  sendFriendRequestService,
} from '#app/modules/friends/friend.service';

const notifyFriendChange = (firstUserId: EntityId, secondUserId: EntityId) => {
  io.to([userRoom(firstUserId), userRoom(secondUserId)]).emit('friends-changed');
};

export const sendFriendRequest = async (req: Request, res: Response) => {
  const { to, message } = friendRequestSchema.parse(req.body);
  const request = await sendFriendRequestService(authenticatedUser(req)._id, to, message);
  notifyFriendChange(authenticatedUser(req)._id, to);
  return res.status(201).json({ message: 'Friend request sent successfully', request });
};

export const acceptFriendRequest = async (req: Request, res: Response) => {
  const requestId = objectIdSchema.parse(req.params.requestId);
  const newFriend = await acceptFriendRequestService(requestId, authenticatedUser(req)._id);
  notifyFriendChange(authenticatedUser(req)._id, newFriend._id);
  return res.status(200).json({ message: 'Friend request accepted', newFriend });
};

export const declineFriendRequest = async (req: Request, res: Response) => {
  const requestId = objectIdSchema.parse(req.params.requestId);
  const requesterId = await declineFriendRequestService(requestId, authenticatedUser(req)._id);
  notifyFriendChange(authenticatedUser(req)._id, requesterId);
  return res.sendStatus(204);
};

export const getAllFriends = async (req: Request, res: Response) => {
  const userId = authenticatedUser(req)._id.toString();
  const relationships = await Friend.find({
    $or: [{ userA: userId }, { userB: userId }],
    status: 'accepted',
  })
    .populate('userA', '_id displayName username avatarUrl')
    .populate('userB', '_id displayName username avatarUrl')
    .lean();

  const formattedFriends = relationships
    .map(({ userA, userB }) => (userA?._id.toString() === userId ? userB : userA))
    .filter(Boolean);
  return res.status(200).json({ formattedFriends });
};

export const getFriendRequests = async (req: Request, res: Response) => {
  const userId = authenticatedUser(req)._id;
  const populateFields = '_id displayName username avatarUrl';
  const [sent, received] = await Promise.all([
    FriendRequest.find({ from: userId, status: 'pending' })
      .populate('to', populateFields)
      .select('to status message createdAt')
      .sort({ createdAt: -1 })
      .lean(),
    FriendRequest.find({ to: userId, status: 'pending' })
      .populate('from', populateFields)
      .select('from status message createdAt')
      .sort({ createdAt: -1 })
      .lean(),
  ]);
  return res.status(200).json({ sent, received });
};

export const removeFriend = async (req: Request, res: Response) => {
  const otherUserId = objectIdSchema.parse(req.params.id);
  const [userA, userB] = getSortedIds(authenticatedUser(req)._id.toString(), otherUserId);
  const result = await Friend.findOneAndDelete({ userA, userB, status: 'accepted' });
  if (!result) return res.status(404).json({ message: 'You and this user are not friends' });
  return res.status(200).json({ message: 'Friend removed successfully' });
};

export const blockUser = async (req: Request, res: Response) => {
  const blockedUserId = objectIdSchema.parse(req.params.id);
  await blockUserService(authenticatedUser(req)._id, blockedUserId);
  return res.status(200).json({ message: 'Block user successfully' });
};

export const unblockUser = async (req: Request, res: Response) => {
  const blockedUserId = objectIdSchema.parse(req.params.id);
  const userId = authenticatedUser(req)._id.toString();
  if (userId === blockedUserId)
    return res.status(400).json({ message: 'You cannot unblock yourself' });

  const [userA, userB] = getSortedIds(userId, blockedUserId);
  const result = await Friend.findOneAndDelete({
    userA,
    userB,
    status: 'blocked',
    blockedBy: userId,
  });
  if (!result)
    return res.status(400).json({ message: "User is not blocked or you didn't block them" });
  return res.status(200).json({ message: 'User unblocked successfully' });
};
