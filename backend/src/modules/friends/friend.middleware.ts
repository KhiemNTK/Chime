import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response, NextFunction } from 'express';
import { HttpError } from '#app/shared/http-error';
import { findNonFriendIds } from '#app/modules/friends/friend.service';
import { MAX_GROUP_PARTICIPANTS } from '#app/modules/conversations/dto/conversation.dto';

export const checkGroupFriendship = async (req: Request, res: Response, next: NextFunction) => {
  if (req.body.type !== 'group') return next();

  const userId = authenticatedUser(req)._id.toString();
  const memberIds = [...new Set<string>(req.body.memberIds)].filter((id) => id !== userId);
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
