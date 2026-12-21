import type { ChimeSocket } from '#app/types/realtime';
import User from '#app/modules/users/user.model';
import { verifyAccessToken } from '#app/modules/auth/access-token';
import { activeSession } from '#app/modules/auth/session.service';

export const socketAuthMiddleware = async (socket: ChimeSocket, next: (error?: Error) => void) => {
  try {
    const token = socket.handshake.auth?.token;
    const claims = typeof token === 'string' ? verifyAccessToken(token) : null;
    if (!claims || !(await activeSession(claims.userId, claims.sessionId))) {
      return next(new Error('Authentication required'));
    }
    const user = await User.findById(claims.userId).select('displayName').lean();
    if (!user) return next(new Error('Authentication required'));

    socket.data.userId = claims.userId;
    socket.data.sessionId = claims.sessionId;
    socket.data.displayName = user.displayName;
    next();
  } catch (error) {
    console.error('Socket authentication failed:', error);
    next(new Error('Authentication unavailable'));
  }
};
