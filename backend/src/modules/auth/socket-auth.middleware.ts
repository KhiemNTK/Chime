import mongoose from 'mongoose';
import type { ChimeSocket } from '#app/types/realtime';
import { requiredEnv } from '#app/libs/env';
import jwt from 'jsonwebtoken';
import User from '#app/modules/users/user.model';

export const socketAuthMiddleware = async (socket: ChimeSocket, next: (error?: Error) => void) => {
  try {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token)
      return next(new Error("Unauthorized - Token doesn't exist"));

    const decoded = jwt.verify(token, requiredEnv('ACCESS_TOKEN_SECRET'));

    if (typeof decoded === 'string' || !mongoose.isObjectIdOrHexString(decoded.userId)) {
      return next(new Error('Unauthorized - Invalid token or expired'));
    }

    const user = await User.findById(decoded.userId).select('-hashedPassword');
    if (!user) return next(new Error("User doesn't exist"));

    socket.data.userId = String(user._id);
    socket.data.displayName = user.displayName;
    next();
  } catch (error) {
    console.error('Error while verifying JWT in socketMiddleware', error);
    next(new Error('Unauthorized'));
  }
};
