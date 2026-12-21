import jwt from 'jsonwebtoken';
import { isObjectIdOrHexString, type Types } from 'mongoose';
import { requiredEnv } from '#app/libs/env';

type Id = Types.ObjectId | string;

export const issueAccessToken = (userId: Id, sessionId: Id) =>
  jwt.sign({ userId: String(userId), sid: String(sessionId) }, requiredEnv('ACCESS_TOKEN_SECRET'), {
    algorithm: 'HS256',
    expiresIn: '30m',
  });

export const verifyAccessToken = (token: string) => {
  const secret = requiredEnv('ACCESS_TOKEN_SECRET');
  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (
      typeof claims !== 'string' &&
      typeof claims.userId === 'string' &&
      typeof claims.sid === 'string' &&
      isObjectIdOrHexString(claims.userId) &&
      isObjectIdOrHexString(claims.sid)
    ) {
      return { userId: claims.userId, sessionId: claims.sid };
    }
  } catch (error) {
    if (!(error instanceof jwt.JsonWebTokenError)) throw error;
  }
  return null;
};
