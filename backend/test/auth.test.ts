import { fixtureOrigin, fixtureJson, requireValue } from './fixtures.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import bcrypt from 'bcrypt';
import express from 'express';
import mongoose from 'mongoose';
import Session from '#app/modules/auth/session.model';
import User from '#app/modules/users/user.model';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import authRoute from '#app/modules/auth/auth.routes';
import { refreshTokenService, signInService, signOutService } from '#app/modules/auth/auth.service';
import { hashRefreshToken, migrateLegacyRefreshTokens } from '#app/modules/auth/session.service';
import { issueAccessToken, verifyAccessToken } from '#app/modules/auth/access-token';
import { authenticatedSessionId, protectedRoute } from '#app/modules/auth/auth.middleware';

test('refresh and sign-out look up the digest of the issued cookie', async (t) => {
  const userId = new mongoose.Types.ObjectId();
  const password = 'test-account-password';
  const hashedPassword = await bcrypt.hash(password, 4);
  process.env.ACCESS_TOKEN_SECRET = 'test-only-signing-key';
  t.mock.method(User, 'findOne', () => ({ lean: async () => ({ _id: userId, hashedPassword }) }));

  let stored: InstanceType<typeof Session> | undefined;
  t.mock.method(Session.prototype, 'save', async function (this: InstanceType<typeof Session>) {
    stored = this;
    return this;
  });
  const { refreshToken, accessToken } = await signInService(
    'fixture-user',
    password,
    'Windows Chrome/144',
  );
  assert.ok(stored);
  const sessionId = String(stored._id);
  assert.equal(stored.refreshToken, hashRefreshToken(refreshToken));
  assert.notEqual(stored.refreshToken, refreshToken);
  assert.equal(stored.deviceName, 'Chrome on Windows');
  assert.deepEqual(verifyAccessToken(accessToken), { userId: String(userId), sessionId });

  t.mock.method(
    Session,
    'findOneAndUpdate',
    (filter: { refreshToken: string; expiresAt: { $gt: Date } }) => {
      assert.ok(stored);
      assert.equal(filter.refreshToken, stored.refreshToken);
      assert.ok(filter.expiresAt.$gt < stored.expiresAt);
      return { select: () => ({ lean: async () => stored }) };
    },
  );
  assert.deepEqual(verifyAccessToken(await refreshTokenService(refreshToken)), {
    userId: String(userId),
    sessionId,
  });
  await assert.rejects(refreshTokenService(stored.refreshToken), { status: 403 });

  const deleteSession = t.mock.method(Session, 'findOneAndDelete', () => ({
    select: () => ({ lean: async () => stored }),
  }));
  assert.equal(await signOutService(refreshToken), sessionId);
  assert.deepEqual(deleteSession.mock.calls[0].arguments, [{ refreshToken: stored.refreshToken }]);
});

test('startup converts existing refresh tokens in bounded, conditional batches', async (t) => {
  const sessions = Array.from({ length: 501 }, (_, index) => ({
    _id: index,
    refreshToken: index.toString(16).padStart(128, '0'),
  }));
  const closeCursor = t.mock.fn(async () => {});
  t.mock.method(Session.collection, 'find', () => ({
    async *[Symbol.asyncIterator]() {
      yield* sessions;
    },
    close: closeCursor,
  }));
  const bulkWrite = t.mock.method(Session.collection, 'bulkWrite', async () => {});

  await migrateLegacyRefreshTokens();
  const batches = bulkWrite.mock.calls.flatMap(({ arguments: args }) => (args[0] ? [args[0]] : []));
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [500, 1],
  );
  for (const [index, operation] of batches.flat().entries()) {
    assert.ok('updateOne' in operation);
    const { updateOne } = operation;
    const payload = updateOne.update;
    assert.ok('$set' in payload);
    assert.equal(updateOne.filter._id, index);
    assert.ok(updateOne.filter.refreshToken.$regex.test(sessions[index].refreshToken));
    assert.equal(
      requireValue(payload.$set).refreshToken,
      hashRefreshToken(sessions[index].refreshToken),
    );
  }
  assert.equal(closeCursor.mock.callCount(), 1);
});

test('protected requests recheck the session after it has been revoked', async (t) => {
  const userId = String(new mongoose.Types.ObjectId());
  const sessionId = String(new mongoose.Types.ObjectId());
  process.env.ACCESS_TOKEN_SECRET = 'test-only-signing-key';
  const token = issueAccessToken(userId, sessionId);
  let active = true;
  t.mock.method(
    Session,
    'exists',
    async (filter: { _id: string; userId: string; expiresAt: { $gt: Date } }) => {
      assert.equal(filter._id, sessionId);
      assert.equal(filter.userId, userId);
      assert.ok(filter.expiresAt.$gt instanceof Date);
      return active ? { _id: sessionId } : null;
    },
  );
  const findUser = t.mock.method(User, 'findById', () => ({
    select: async () => ({ _id: userId }),
  }));
  const app = express();
  app.get('/session', protectedRoute, (req, res) => {
    res.json({ sessionId: authenticatedSessionId(req) });
  });
  app.use(globalErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const call = () =>
    fetch(`${fixtureOrigin(server)}/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  assert.deepEqual(await fixtureJson(await call()), { sessionId });
  active = false;
  const revoked = await call();
  assert.equal(revoked.status, 403);
  assert.deepEqual(await fixtureJson(revoked), { message: 'Invalid token' });
  assert.equal(findUser.mock.callCount(), 1);
});

test('auth limiter responds with 429 before invoking the sign-in handler again', async (t) => {
  const findUser = t.mock.method(User, 'findOne', () => ({ lean: async () => null }));
  const app = express();
  app.use(express.json());
  app.use(authRoute);
  app.use(globalErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');

  const url = `${fixtureOrigin(server)}/signin`;
  const attempt = () =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'fixture-user', password: 'test-account-password' }),
    });
  for (let index = 0; index < 15; index += 1) {
    const response = await attempt();
    assert.equal(response.status, 401);
    await response.json();
  }
  const limited = await attempt();
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal(typeof (await fixtureJson<{ message: unknown }>(limited)).message, 'string');
  assert.equal(findUser.mock.callCount(), 15);
});
