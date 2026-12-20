import { HttpError } from '#app/shared/http-error';
import type { SignUpInput } from '#app/modules/auth/dto/auth.dto';
import { requiredEnv } from '#app/libs/env';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import User from '#app/modules/users/user.model';
import Session from '#app/modules/auth/session.model';
import { hashRefreshToken, isRefreshToken } from '#app/modules/auth/session.service';

const ACCESS_TOKEN_TTL = '30m'; // 30 minutes
const REFRESH_TOKEN_TTL = 14 * 24 * 60 * 60 * 1000; // 14 days in milliseconds

export const signUpService = async (userData: SignUpInput) => {
  const { username, email, password, firstName, lastName } = userData;

  const duplicateUser = await User.exists({ username });
  if (duplicateUser) {
    throw new HttpError(409, 'Username already taken');
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  await User.create({
    username,
    hashedPassword,
    email,
    displayName: `${firstName} ${lastName}`,
  });
};

export const signInService = async (username: string, password: string) => {
  const user = await User.findOne({ username }).lean();
  if (!user) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const passwordMatch = await bcrypt.compare(password, user.hashedPassword);
  if (!passwordMatch) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const accessToken = jwt.sign({ userId: user._id }, requiredEnv('ACCESS_TOKEN_SECRET'), {
    expiresIn: ACCESS_TOKEN_TTL,
  });

  const refreshToken = crypto.randomBytes(64).toString('hex');

  await Session.create({
    userId: user._id,
    refreshToken: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL),
  });

  const { hashedPassword: _hash, ...profile } = user;

  return { user: profile, accessToken, refreshToken, REFRESH_TOKEN_TTL };
};

export const signOutService = async (refreshToken: unknown) => {
  if (!isRefreshToken(refreshToken)) return;
  await Session.deleteOne({ refreshToken: hashRefreshToken(refreshToken) });
};

export const refreshTokenService = async (refreshToken: unknown) => {
  if (!refreshToken) {
    throw new HttpError(401, 'Token not found');
  }

  if (!isRefreshToken(refreshToken)) throw new HttpError(403, 'Invalid refresh token');

  const session = await Session.findOne({
    refreshToken: hashRefreshToken(refreshToken),
    expiresAt: { $gt: new Date() },
  })
    .select('userId')
    .lean();
  if (!session) {
    throw new HttpError(403, 'Invalid refresh token');
  }

  const accessToken = jwt.sign({ userId: session.userId }, requiredEnv('ACCESS_TOKEN_SECRET'), {
    expiresIn: ACCESS_TOKEN_TTL,
  });

  return accessToken;
};
