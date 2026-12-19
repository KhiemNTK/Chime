import { z } from 'zod';
import FriendRequest from '../models/FriendRequest.js';
import Friend from '../models/Friend.js';
import { getSortedIds } from '../utils/messageHelper.js';
import { objectIdSchema } from '../validations/conversation.validation.js';
import { io } from '../socket/index.js';
import { userRoom } from '../socket/conversationRooms.js';
import {
  acceptFriendRequestService,
  blockUserService,
  declineFriendRequestService,
  sendFriendRequestService,
} from '../services/friend.service.js';

const friendRequestSchema = z.object({
  to: objectIdSchema,
  message: z.string().trim().max(300).optional(),
});

const notifyFriendChange = (firstUserId, secondUserId) => {
  io.to([userRoom(firstUserId), userRoom(secondUserId)]).emit('friends-changed');
};

export const sendFriendRequest = async (req, res) => {
  const { to, message } = friendRequestSchema.parse(req.body);
  const request = await sendFriendRequestService(req.user._id, to, message);
  notifyFriendChange(req.user._id, to);
  return res.status(201).json({ message: 'Friend request sent successfully', request });
};

export const acceptFriendRequest = async (req, res) => {
  const requestId = objectIdSchema.parse(req.params.requestId);
  const newFriend = await acceptFriendRequestService(requestId, req.user._id);
  notifyFriendChange(req.user._id, newFriend._id);
  return res.status(200).json({ message: 'Friend request accepted', newFriend });
};

export const declineFriendRequest = async (req, res) => {
  const requestId = objectIdSchema.parse(req.params.requestId);
  const requesterId = await declineFriendRequestService(requestId, req.user._id);
  notifyFriendChange(req.user._id, requesterId);
  return res.sendStatus(204);
};

export const getAllFriends = async (req, res) => {
  const userId = req.user._id.toString();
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

export const getFriendRequests = async (req, res) => {
  const userId = req.user._id;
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

export const removeFriend = async (req, res) => {
  const otherUserId = objectIdSchema.parse(req.params.id);
  const [userA, userB] = getSortedIds(req.user._id.toString(), otherUserId);
  const result = await Friend.findOneAndDelete({ userA, userB, status: 'accepted' });
  if (!result) return res.status(404).json({ message: 'You and this user are not friends' });
  return res.status(200).json({ message: 'Friend removed successfully' });
};

export const blockUser = async (req, res) => {
  const blockedUserId = objectIdSchema.parse(req.params.id);
  await blockUserService(req.user._id, blockedUserId);
  return res.status(200).json({ message: 'Block user successfully' });
};

export const unblockUser = async (req, res) => {
  const blockedUserId = objectIdSchema.parse(req.params.id);
  const userId = req.user._id.toString();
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
