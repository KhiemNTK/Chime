import { z } from 'zod';
import Friend from '../models/Friend.js';
import User from '../models/User.js';
import { getSortedIds } from '../utils/messageHelper.js';

const usernameSchema = z.string().trim().min(1, 'Username is required').toLowerCase();

export const searchUser = async (req, res) => {
  const username = usernameSchema.parse(req.query.username);
  const user = await User.findOne({ username, _id: { $ne: req.user._id } })
    .select('_id username displayName avatarUrl')
    .lean();
  if (!user) return res.status(200).json({ user: null });

  const [userA, userB] = getSortedIds(req.user._id.toString(), user._id.toString());
  const blocked = await Friend.exists({ userA, userB, status: 'blocked' });
  return res.status(200).json({ user: blocked ? null : user });
};

export const authMe = async (req, res) => {
  try {
    const user = req.user; //from authMiddleware

    return res.status(200).json({ user });
  } catch (error) {
    console.error('Error fetching authenticated user:', error);
    res.status(500).json({ message: 'Server Error' });
  }
};
