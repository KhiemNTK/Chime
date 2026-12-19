import Friend from '../models/Friend.js';
import { getSortedIds } from '../utils/messageHelper.js';
import { HttpError } from '../services/auth.service.js';

export const checkGroupFriendship = async (req, res, next) => {
  if (req.body.type !== 'group') return next();

  const userId = req.user._id.toString();
  const memberIds = [...new Set(req.body.memberIds)].filter((id) => id !== userId);
  if (memberIds.length < 2) throw new HttpError(400, 'Group must have at least two members');

  const notFriends = (
    await Promise.all(
      memberIds.map(async (memberId) => {
        const [userA, userB] = getSortedIds(userId, memberId);
        const friendship = await Friend.exists({ userA, userB, status: 'accepted' });
        return friendship ? null : memberId;
      }),
    )
  ).filter(Boolean);

  if (notFriends.length > 0) {
    return res
      .status(403)
      .json({ message: 'You can only add friends to the conversation', notFriends });
  }
  next();
};
