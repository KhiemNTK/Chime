import { fixtureOrigin, fixtureJson, requireValue } from './fixtures.js';
import type { FixtureUser } from './fixtures.js';
import type { Types } from 'mongoose';
import type { PushPayload } from '#app/modules/notifications/web-push';
import { pushConfig } from '#app/modules/notifications/web-push';
import { database as mongoDatabase } from '#app/libs/db';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import PushDelivery from '#app/modules/notifications/push-delivery.model';
import PushSubscription from '#app/modules/notifications/push-subscription.model';
import Session from '#app/modules/auth/session.model';
import User from '#app/modules/users/user.model';
import VoiceCall from '#app/modules/voice/voice-call.model';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import conversationRoute from '#app/modules/conversations/conversation.routes';
import messageRoute from '#app/modules/messages/message.routes';
import notificationRoute from '#app/modules/notifications/notification.routes';
import { dispatchMessageBatch } from '#app/modules/messages/message-outbox.service';
import { dispatchPushBatch } from '#app/modules/notifications/push-delivery.service';
import { hashRefreshToken } from '#app/modules/auth/session.service';
import { finishVoiceCall } from '#app/modules/voice/call-history.service';

type Account = {
  user: FixtureUser & { username: string };
  session: { _id: Types.ObjectId };
  refresh: string;
};

const port = process.env.CHIME_TEST_MONGO_PORT;

test(
  'Web Push authenticates devices, suppresses online or read messages, and retries delivery',
  { skip: !port },
  async (t) => {
    assert.ok(port);
    assert.match(port, /^\d+$/);
    const database = `chime_push_${randomUUID().replaceAll('-', '')}`;
    const secret = randomUUID();
    process.env.ACCESS_TOKEN_SECRET = secret;
    process.env.WEB_PUSH_SUBJECT = 'mailto:fixture@example.test';
    process.env.WEB_PUSH_PUBLIC_KEY = 'synthetic-public-key';
    process.env.WEB_PUSH_PRIVATE_KEY = 'synthetic-private-key';
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`);
    t.after(async () => {
      try {
        if (mongoose.connection.db?.databaseName === database)
          await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all(
      [Conversation, Message, MessageOutbox, PushDelivery, PushSubscription, Session, User].map(
        (model) => model.init(),
      ),
    );

    const users = await User.create(
      ['sender', 'offline', 'online', 'mentioned', 'muted', 'expired', 'read', 'revoked'].map(
        (name) => ({
          username: name,
          email: `${name}@example.test`,
          displayName: name,
          hashedPassword: 'fixture',
        }),
      ),
    );
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Push fixture', createdBy: users[0]._id },
      participants: users.map(({ _id }) => ({ userId: _id })),
    });
    const accounts = await Promise.all(
      users.map(async (user) => {
        const refresh = randomBytes(64).toString('hex');
        const session = await Session.create({
          userId: user._id,
          refreshToken: hashRefreshToken(refresh),
          expiresAt: new Date(Date.now() + 600_000),
        });
        return { user, session, refresh };
      }),
    );
    const app = express();
    app.use(express.json(), cookieParser(), protectedRoute);
    app.use('/notifications', notificationRoute);
    app.use('/conversations', conversationRoute);
    app.use('/messages', messageRoute);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');

    const call = (
      path: string,
      account: Account,
      method = 'GET',
      body?: object,
      cookie = account.refresh,
    ) =>
      fetch(`${fixtureOrigin(server)}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ userId: account.user._id, sid: account.session._id }, secret)}`,
          Cookie: `refreshToken=${cookie}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
    const makeSubscription = ({ user }: Account) => ({
      endpoint: `https://fcm.googleapis.com/fcm/send/${user.username}`,
      keys: {
        p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'),
        auth: Buffer.alloc(16).toString('base64url'),
      },
    });

    const [sender, offline, online, mentioned, muted, expired, read, revoked] = accounts;
    const device = '/notifications/device';
    assert.equal(
      (
        await call(device, offline, 'PUT', {
          ...makeSubscription(offline),
          endpoint: 'https://127.0.0.1/push',
        })
      ).status,
      400,
    );
    assert.equal(
      (await call(device, offline, 'PUT', makeSubscription(offline), sender.refresh)).status,
      401,
    );
    for (const account of accounts)
      assert.equal((await call(device, account, 'PUT', makeSubscription(account))).status, 204);
    const status = await call(device, offline);
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await status.json(), {
      enabled: true,
      registered: true,
      publicKey: 'synthetic-public-key',
    });

    const conversation = `/conversations/${group.id}`;
    assert.deepEqual(
      await (await call(`${conversation}/notifications`, muted, 'PATCH', { muted: true })).json(),
      { muted: true },
    );
    assert.deepEqual(await (await call(`${conversation}/notifications`, sender)).json(), {
      muted: false,
    });

    const send = async (content: string) => {
      const response = await call('/messages/group', sender, 'POST', {
        conversationId: group.id,
        content,
        clientMessageId: randomUUID(),
      });
      assert.equal(response.status, 201);
      return (await fixtureJson<{ message: { _id: string } }>(response)).message;
    };
    const bus = mongoDatabase().collection('push_test_socket_events');
    await bus.createIndex({ createdAt: 1 });
    const first = await send('Hi @MENTIONED, @muted and someone@online.example');
    assert.equal(await dispatchMessageBatch(bus, { enablePush: true }), 1);
    assert.equal(await dispatchMessageBatch(bus, { enablePush: true }), 0);
    assert.equal(await PushDelivery.countDocuments(), 6);
    assert.equal(await PushDelivery.exists({ subscriptionId: muted.session._id }), null);
    assert.equal(
      (await call(`${conversation}/seen`, read, 'PATCH', { lastMessageId: first._id })).status,
      200,
    );
    await send('A newer unread message that never entered this push batch');
    await Session.deleteOne({ _id: revoked.session._id });

    const sent: { userId: string; payload: PushPayload }[] = [];
    let transient = true;
    const config = requireValue(pushConfig());
    const options: Parameters<typeof dispatchPushBatch>[0] = {
      config,
      onlineUsers: async () => new Set([String(online.user._id), String(mentioned.user._id)]),
      deliver: async (subscription, payload) => {
        if (subscription._id.equals(expired.session._id)) throw { statusCode: 410 };
        if (subscription._id.equals(offline.session._id) && transient) {
          transient = false;
          throw { statusCode: 503, headers: { 'retry-after': '3' } };
        }
        sent.push({ userId: String(subscription.userId), payload });
      },
    };
    await Promise.all([dispatchPushBatch(options), dispatchPushBatch(options)]);
    assert.deepEqual(sent, [
      {
        userId: String(mentioned.user._id),
        payload: { conversationId: group.id, messageId: first._id, mention: true },
      },
    ]);
    assert.equal(await PushSubscription.exists({ _id: expired.session._id }), null);
    const retry = await PushDelivery.findOne().lean().orFail();
    assert.ok(retry.subscriptionId.equals(offline.session._id));
    assert.equal(retry.attempts, 1);
    assert.ok(retry.availableAt > new Date());
    await PushDelivery.updateOne({ _id: retry._id }, { $set: { availableAt: new Date(0) } });
    await dispatchPushBatch(options);
    assert.equal(sent.at(-1)?.userId, String(offline.user._id));
    assert.equal(sent.at(-1)?.payload.mention, false);
    assert.equal(await PushDelivery.countDocuments(), 0);

    await t.test('missed calls enqueue one private push and skip read or muted calls', async () => {
      const io = { to: () => ({ emit: () => true }) };
      const openMissed = async (recipient: Account) => {
        const chat = await Conversation.create({
          type: 'direct',
          participants: [sender, recipient].map(({ user: { _id } }) => ({ userId: _id })),
        });
        await Friend.create({
          userA: sender.user._id,
          userB: recipient.user._id,
          requester: sender.user._id,
          status: 'accepted',
        });
        const now = new Date();
        const pending = await VoiceCall.create({
          callId: randomUUID(),
          conversationId: chat._id,
          users: [sender.user._id, recipient.user._id],
          active: true,
          startedAt: now,
          nextDeadline: now,
        });
        const finished = await Promise.all([
          finishVoiceCall(io, { _id: pending._id }, 'timeout'),
          finishVoiceCall(io, { _id: pending._id }, 'timeout'),
        ]);
        assert.equal(finished.filter(Boolean).length, 1);
        assert.equal(await PushDelivery.countDocuments({ messageId: pending._id }), 1);
        return { chat, pending };
      };
      const missed = await openMissed(offline);
      const marked = await openMissed(online);
      const mutedCall = await openMissed(muted);
      const blocked = await openMissed(read);
      const [userA, userB] = [sender.user.id, read.user.id].sort();
      await Friend.updateOne({ userA, userB }, { $set: { status: 'blocked' } });
      const repeated = await VoiceCall.create({
        callId: randomUUID(),
        conversationId: missed.chat._id,
        users: [sender.user._id, offline.user._id],
        active: true,
        startedAt: new Date(),
      });
      await finishVoiceCall(io, { _id: repeated._id }, 'offline');
      assert.equal(await PushDelivery.exists({ messageId: repeated._id }), null);
      assert.equal(
        (
          await call(`/conversations/${marked.chat.id}/calls/seen`, online, 'PATCH', {
            throughId: marked.pending.id,
          })
        ).status,
        204,
      );
      assert.equal(
        (
          await call(`/conversations/${mutedCall.chat.id}/notifications`, muted, 'PATCH', {
            muted: true,
          })
        ).status,
        200,
      );
      const delivered: { userId: string; payload: PushPayload }[] = [];
      await dispatchPushBatch({
        config,
        onlineUsers: async () => new Set([String(offline.user._id)]),
        deliver: async (subscription, payload) =>
          delivered.push({ userId: String(subscription.userId), payload }),
      });
      assert.deepEqual(delivered, [
        {
          userId: String(offline.user._id),
          payload: {
            conversationId: missed.chat.id,
            messageId: missed.pending.id,
            kind: 'missed-call',
          },
        },
      ]);
      assert.equal(await PushDelivery.countDocuments(), 0);
      assert.ok(await VoiceCall.exists({ _id: blocked.pending._id, outcome: 'missed' }));
    });

    assert.equal((await call(device, offline, 'DELETE')).status, 204);
    assert.equal(await PushSubscription.exists({ _id: offline.session._id }), null);
  },
);
