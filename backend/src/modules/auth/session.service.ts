import type { mongo } from 'mongoose';
import { createHash } from 'node:crypto';
import Session from '#app/modules/auth/session.model';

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
