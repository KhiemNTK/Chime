import { systemPermissions } from '#app/modules/authorization/ability';
import { usernameSchema } from '#app/modules/users/dto/user.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response } from 'express';
import Friend from '#app/modules/friends/friend.model';
import User from '#app/modules/users/user.model';
import { getSortedIds } from '#app/shared/identifiers';

export const searchUser = async (req: Request, res: Response) => {
  const username = usernameSchema.parse(req.query.username);
  const user = await User.findOne({ username, _id: { $ne: authenticatedUser(req)._id } })
    .select('_id username displayName avatarUrl')
    .lean();
  if (!user) return res.status(200).json({ user: null });

  const [userA, userB] = getSortedIds(authenticatedUser(req)._id.toString(), user._id.toString());
  const blocked = await Friend.exists({ userA, userB, status: 'blocked' });
  return res.status(200).json({ user: blocked ? null : user });
};

export const authMe = async (req: Request, res: Response) => {
  try {
    const user = authenticatedUser(req);

    return res
      .set('Cache-Control', 'no-store')
      .json({
        user: {
          ...(user instanceof User ? user.toObject() : user),
          permissions: systemPermissions({ id: user._id, role: user.role }),
        },
      });
  } catch (error) {
    console.error('Error fetching authenticated user:', error);
    res.status(500).json({ message: 'Server Error' });
  }
};
