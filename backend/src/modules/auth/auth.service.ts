import { HttpError } from '#app/shared/http-error';
import type { SignUpInput } from '#app/modules/auth/dto/auth.dto';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import User from '#app/modules/users/user.model';
import Session from '#app/modules/auth/session.model';
import {
  describeDevice,
  hashRefreshToken,
  isRefreshToken,
} from '#app/modules/auth/session.service';
import { issueAccessToken } from '#app/modules/auth/access-token';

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

export const signInService = async (username: string, password: string, userAgent?: string) => {
  const user = await User.findOne({ username }).lean();
  if (!user) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const passwordMatch = await bcrypt.compare(password, user.hashedPassword);
  if (!passwordMatch) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const refreshToken = crypto.randomBytes(64).toString('hex');
  const session = new Session({
    userId: user._id,
    refreshToken: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL),
    deviceName: describeDevice(userAgent),
  });
  const accessToken = issueAccessToken(user._id, session._id);
  await session.save();

  const { hashedPassword: _hash, ...profile } = user;

  return { user: profile, accessToken, refreshToken, REFRESH_TOKEN_TTL };
};

export const signOutService = async (refreshToken: unknown) => {
  if (!isRefreshToken(refreshToken)) return;
  const session = await Session.findOneAndDelete({ refreshToken: hashRefreshToken(refreshToken) })
    .select('_id')
    .lean();
  return session ? String(session._id) : undefined;
};

export const refreshTokenService = async (refreshToken: unknown) => {
  if (!refreshToken) {
    throw new HttpError(401, 'Token not found');
  }

  if (!isRefreshToken(refreshToken)) throw new HttpError(403, 'Invalid refresh token');

  const now = new Date();
  const session = await Session.findOneAndUpdate(
    { refreshToken: hashRefreshToken(refreshToken), expiresAt: { $gt: now } },
    { $max: { updatedAt: now } },
    { timestamps: false },
  )
    .select('userId')
    .lean();
  if (!session) {
    throw new HttpError(403, 'Invalid refresh token');
  }

  return issueAccessToken(session.userId, session._id);
};
