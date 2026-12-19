import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import { sendGroupMessage } from '../src/controllers/messageController.js';
import { connectDB } from '../src/libs/db.js';
import Conversation from '../src/models/Conversation.js';
import Friend from '../src/models/Friend.js';
import FriendRequest from '../src/models/FriendRequest.js';
import Message from '../src/models/Message.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';
import { refreshTokenService, signOutService } from '../src/services/auth.service.js';
import {
  acceptFriendRequestService,
  blockUserService,
  declineFriendRequestService,
  sendFriendRequestService,
} from '../src/services/friend.service.js';
import { hashRefreshToken, migrateLegacyRefreshTokens } from '../src/services/session.service.js';

const port = process.env.CHIME_TEST_MONGO_PORT;

test('production flows on a local MongoDB replica set', { skip: !port }, async (t) => {
  assert.match(port, /^\d+$/);
  assert.ok(Number(port) > 0 && Number(port) < 65536);
  const database = `chime_test_${randomUUID().replaceAll('-', '')}`;
  process.env.MONGODB_CONNECTION_STRING = `mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`;
  t.after(async () => {
    try {
      if (mongoose.connection.db?.databaseName === database)
        await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  await connectDB();
  await Promise.all(
    [Conversation, Friend, FriendRequest, Message, Session, User].map((model) => model.init()),
  );

  const users = await User.create(
    ['first', 'second', 'third'].map((name) => ({
      username: name,
      email: `${name}@example.test`,
      displayName: name,
      hashedPassword: 'unused-test-fixture',
    })),
  );
  const [first, second, third] = users.map((user) => user._id);

  await t.test(
    'opposite invites leave one pending request and acceptance can be retried',
    async (caseTest) => {
      const requests = await Promise.allSettled([
        sendFriendRequestService(first, String(second)),
        sendFriendRequestService(second, String(first)),
      ]);
      const created = requests.find((result) => result.status === 'fulfilled');
      assert.equal(requests.filter((result) => result.status === 'fulfilled').length, 1);
      assert.equal(requests.find((result) => result.status === 'rejected').reason.status, 409);
      assert.equal(await FriendRequest.countDocuments({ status: 'pending' }), 1);

      const { _id: requestId, to: recipientId, from: senderId } = created.value;
      const failure = caseTest.mock.method(FriendRequest, 'deleteMany', async () => {
        throw new Error('Simulated request deletion failure');
      });
      try {
        await assert.rejects(
          acceptFriendRequestService(requestId, recipientId),
          /Simulated request deletion failure/,
        );
      } finally {
        failure.mock.restore();
      }
      assert.equal(await Friend.countDocuments({ status: 'accepted' }), 0);
      assert.ok(await FriendRequest.exists({ _id: requestId }));

      const accepted = await Promise.all([
        acceptFriendRequestService(requestId, recipientId),
        acceptFriendRequestService(requestId, recipientId),
      ]);
      assert.ok(accepted.every((user) => user._id.equals(senderId)));
      assert.equal(await Friend.countDocuments({ status: 'accepted' }), 1);
      assert.equal(await FriendRequest.countDocuments({ status: 'pending' }), 0);
    },
  );

  await t.test(
    'declining allows a later invite and blocking removes the pending request',
    async () => {
      const request = await sendFriendRequestService(second, String(third));
      await declineFriendRequestService(request._id, third);
      const newRequest = await sendFriendRequestService(second, String(third));
      const results = await Promise.allSettled([
        acceptFriendRequestService(newRequest._id, third),
        blockUserService(second, String(third)),
      ]);
      assert.equal(results[1].status, 'fulfilled');
      assert.ok(await Friend.exists({ status: 'blocked', blockedBy: second }));
      assert.equal(await FriendRequest.countDocuments({ status: 'pending' }), 0);
    },
  );

  await t.test('two concurrent messages persist with correct unread counts', async () => {
    const conversation = await Conversation.create({
      type: 'group',
      group: { name: 'Fixture group', createdBy: first },
      participants: [first, second, third].map((userId) => ({ userId })),
    });
    const send = (senderId, content) =>
      sendGroupMessage(
        {
          user: { _id: senderId },
          body: { conversationId: String(conversation._id), content },
        },
        {
          status(code) {
            assert.equal(code, 201);
            return this;
          },
          json(body) {
            return body.message;
          },
        },
      );
    const messages = await Promise.all([
      send(first, 'First message'),
      send(second, 'Second message'),
    ]);
    const stored = await Conversation.findById(conversation._id);
    assert.equal(await Message.countDocuments({ conversationId: conversation._id }), 2);
    assert.equal(stored.unreadCounts.get(String(third)), 2);
    assert.ok(messages.some((message) => String(message._id) === stored.lastMessage._id));
  });

  await t.test('existing refresh tokens migrate once without invalidating the cookie', async () => {
    process.env.ACCESS_TOKEN_SECRET = 'test-only-signing-key';
    const rawToken = 'a'.repeat(128);
    const { insertedId } = await Session.collection.insertOne({
      userId: first,
      refreshToken: rawToken,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await migrateLegacyRefreshTokens();
    await migrateLegacyRefreshTokens();
    const session = await Session.collection.findOne({ _id: insertedId });
    assert.equal(session.refreshToken, hashRefreshToken(rawToken));
    assert.match(await refreshTokenService(rawToken), /^[^.]+\.[^.]+\.[^.]+$/);
    await signOutService(rawToken);
    assert.equal(await Session.collection.findOne({ _id: insertedId }), null);
  });
});
