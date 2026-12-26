import { assertAllowed, ownedSubject, ownerScope } from '#app/modules/authorization/ability';
import type { mongo, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import Session from '#app/modules/auth/session.model';
import { HttpError } from '#app/shared/http-error';

type UserId = Types.ObjectId | string;
const sessionPageSize = 20;

export const activeSession = (userId: UserId, sessionId: string) =>
  Session.exists({ _id: sessionId, userId, expiresAt: { $gt: new Date() } });

export const listSessions = async (userId: UserId, currentId: string, before?: string) => {
  const sessions = await Session.find({
    ...ownerScope('userId', userId),
    expiresAt: { $gt: new Date() },
    ...(before && { _id: { $lt: before } }),
  })
    .select('deviceName createdAt updatedAt expiresAt')
    .sort({ _id: -1 })
    .limit(sessionPageSize + 1)
    .lean();
  const items = sessions.slice(0, sessionPageSize).map((session) => {
    const id = String(session._id);
    const createdAt = session.createdAt ?? session._id.getTimestamp();
    return {
      id,
      deviceName: session.deviceName ?? 'Unknown browser',
      current: id === currentId,
      createdAt,
      lastActiveAt: session.updatedAt ?? createdAt,
      expiresAt: session.expiresAt,
    };
  });
  return {
    items,
    nextCursor: sessions.length > sessionPageSize ? items[sessionPageSize - 1].id : null,
  };
};

export const deleteOtherSession = async (userId: UserId, currentId: string, sessionId: string) => {
  assertAllowed({ id: userId }, 'delete', ownedSubject('Session', { userId: String(userId) }));
  if (sessionId === currentId) throw new HttpError(409, 'Use Sign out for the current session');
  // The owner filter makes missing and foreign sessions behave identically.
  const deleted = await Session.findOneAndDelete({ _id: sessionId, userId }).select('_id').lean();
  return deleted ? String(deleted._id) : undefined;
};

export const describeDevice = (userAgent = '') => {
  const agent = userAgent.slice(0, 512);
  const browser = [
    [/Edg(?:A|iOS)?\//, 'Edge'],
    [/OPR\/|OPT\//, 'Opera'],
    [/SamsungBrowser\//, 'Samsung Internet'],
    [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Version\/.*Safari\//, 'Safari'],
  ] as const;
  const platform = [
    [/iPhone|iPad|iPod/, 'iOS'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'],
    [/Macintosh|Mac OS X/, 'macOS'],
    [/Linux/, 'Linux'],
  ] as const;
  const name = browser.find(([pattern]) => pattern.test(agent))?.[1] ?? 'Unknown browser';
  const os = platform.find(([pattern]) => pattern.test(agent))?.[1];
  return os ? name + ' on ' + os : name;
};

const rawTokenPattern = /^[a-f0-9]{128}$/;
const digestPrefix = 'sha256:';

export const isRefreshToken = (token: unknown): token is string =>
  typeof token === 'string' && rawTokenPattern.test(token);

export const hashRefreshToken = (token: string) =>
  digestPrefix + createHash('sha256').update(token).digest('hex');

export const migrateLegacyRefreshTokens = async () => {
  // The existing unique index also covers the digests. Legacy hex tokens sort before the prefix.
  const legacy = { $lt: digestPrefix, $regex: rawTokenPattern };
  const cursor = Session.collection.find(
    { refreshToken: legacy },
    { projection: { _id: 1, refreshToken: 1 } },
  );
  let updates: mongo.AnyBulkWriteOperation[] = [];
  try {
    for await (const session of cursor) {
      updates.push({
        updateOne: {
          filter: { _id: session._id, refreshToken: legacy },
          update: { $set: { refreshToken: hashRefreshToken(session.refreshToken) } },
        },
      });
      if (updates.length === 500) {
        await Session.collection.bulkWrite(updates, { ordered: false });
        updates = [];
      }
    }
    if (updates.length > 0) await Session.collection.bulkWrite(updates, { ordered: false });
  } finally {
    await cursor.close();
  }
};
