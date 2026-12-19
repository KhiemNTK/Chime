import Friend from '../models/Friend.js';
import { HttpError } from '../services/auth.service.js';
import { MAX_GROUP_PARTICIPANTS } from '../validations/conversation.validation.js';

export const checkGroupFriendship = async (req, res, next) => {
  if (req.body.type !== 'group') return next();

  const userId = req.user._id.toString();
  const memberIds = [...new Set(req.body.memberIds)].filter((id) => id !== userId);
  if (memberIds.length < 2) throw new HttpError(400, 'Group must have at least two members');

  if (memberIds.length >= MAX_GROUP_PARTICIPANTS) {
    throw new HttpError(400, `Group cannot exceed ${MAX_GROUP_PARTICIPANTS} participants`);
  }

  const friendships = await Friend.find({
    status: 'accepted',
    $or: [
      { userA: userId, userB: { $in: memberIds } },
      { userB: userId, userA: { $in: memberIds } },
    ],
  })
    .select('userA userB -_id')
    .lean();
  const friends = new Set(
    friendships.map(({ userA, userB }) =>
      userA.toString() === userId ? userB.toString() : userA.toString(),
    ),
  );
  const notFriends = memberIds.filter((id) => !friends.has(id));

  if (notFriends.length > 0) {
    return res
      .status(403)
      .json({ message: 'You can only add friends to the conversation', notFriends });
  }
  next();
};
