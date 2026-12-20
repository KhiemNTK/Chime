import { HttpError } from '#app/services/auth.service';
import { findNonFriendIds } from '#app/services/friend.service';
import { MAX_GROUP_PARTICIPANTS } from '#app/validations/conversation.validation';

export const checkGroupFriendship = async (req, res, next) => {
  if (req.body.type !== 'group') return next();

  const userId = req.user._id.toString();
  const memberIds = [...new Set(req.body.memberIds)].filter((id) => id !== userId);
  if (memberIds.length < 2) throw new HttpError(400, 'Group must have at least two members');

  if (memberIds.length >= MAX_GROUP_PARTICIPANTS) {
    throw new HttpError(400, `Group cannot exceed ${MAX_GROUP_PARTICIPANTS} participants`);
  }

  const notFriends = await findNonFriendIds(userId, memberIds);

  if (notFriends.length > 0) {
    return res
      .status(403)
      .json({ message: 'You can only add friends to the conversation', notFriends });
  }
  next();
};
