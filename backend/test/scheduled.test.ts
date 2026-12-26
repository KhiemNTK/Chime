import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createFixtureSessionIds, fixtureJson, fixtureOrigin, requireValue } from './fixtures.js';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import conversationRoute from '#app/modules/conversations/conversation.routes';
import Conversation from '#app/modules/conversations/conversation.model';
import { getOrCreateDirectConversation } from '#app/modules/conversations/direct-conversation.service';
import Friend from '#app/modules/friends/friend.model';
import { blockUserService } from '#app/modules/friends/friend.service';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import ScheduledMessage from '#app/modules/scheduled-messages/scheduled-message.model';
import { dispatchScheduledMessages } from '#app/modules/scheduled-messages/scheduled-message.worker';
import User from '#app/modules/users/user.model';
import { getSortedIds } from '#app/shared/identifiers';

type Schedule = {
  id: string;
  content: string | null;
  sendAt: string;
  status: string;
  messageId: string | null;
};
const port = process.env.CHIME_TEST_MONGO_PORT;

test(
  'durable scheduled messages on a local replica set',
  { skip: !port, timeout: 30_000 },
  async (t) => {
    assert.match(requireValue(port), /^\d+$/);
    const dbName = `chime_schedule_${randomUUID().replaceAll('-', '')}`;
    const secret = randomUUID();
    process.env.ACCESS_TOKEN_SECRET = secret;
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${dbName}?serverSelectionTimeoutMS=5000`);
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all(
      [Conversation, Friend, Message, MessageOutbox, ScheduledMessage, User].map((model) =>
        model.init(),
      ),
    );
    const [owner, member] = await User.create(
      ['owner', 'member'].map((username) => ({
        username,
        email: username + '@example.test',
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    const sessionFor = await createFixtureSessionIds([owner._id, member._id]);
    const app = express();
    app.use(express.json(), protectedRoute);
    app.use('/conversations', conversationRoute);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');

    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Schedule fixture', ownerId: owner._id },
      participants: [{ userId: owner._id }, { userId: member._id }],
    });
    const schedulePath = (conversationId: unknown) =>
      `/conversations/${conversationId}/scheduled-messages`;
    const call = (path: string, method = 'GET', body?: object, sender = owner._id) =>
      fetch(fixtureOrigin(server) + path, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ userId: sender, sid: sessionFor(sender) }, secret)}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
    const future = new Date(Date.now() + 120_000);
    const schedule = (conversationId: unknown, content: string, sender = owner._id) =>
      call(
        schedulePath(conversationId),
        'POST',
        { content, sendAt: future.toISOString(), clientRequestId: randomUUID() },
        sender,
      );
    const item = async (response: Response) =>
      (await fixtureJson<{ item: Schedule }>(response)).item;

    await t.test(
      'replays creation safely and commits message, unread count and outbox once',
      async () => {
        const localTime = new Date(future.getTime() + 7 * 60 * 60 * 1000)
          .toISOString()
          .replace(/Z$/, '+07:00');
        const payload = {
          content: 'Scheduled only once',
          sendAt: localTime,
          clientRequestId: randomUUID(),
        };
        const path = schedulePath(group._id);
        const replies = await Promise.all([
          call(path, 'POST', payload),
          call(path, 'POST', payload),
        ]);
        assert.deepEqual(replies.map(({ status }) => status).sort(), [200, 201]);
        const [saved, retry] = await Promise.all(replies.map(item));
        assert.equal(saved.id, retry.id);
        assert.equal(saved.sendAt, future.toISOString());
        assert.equal(
          (await call(path, 'POST', { ...payload, content: 'Other content' })).status,
          409,
        );
        assert.equal(
          (
            await call(path, 'POST', {
              ...payload,
              clientRequestId: randomUUID(),
              sendAt: new Date().toISOString(),
            })
          ).status,
          400,
        );
        assert.equal(
          (await call(path, 'POST', { ...payload, attachmentId: group.id })).status,
          400,
        );

        const memberList = await call(path, 'GET', undefined, member._id);
        assert.equal(memberList.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await fixtureJson(memberList), { items: [], nextCursor: null });
        assert.equal(
          (await call(path + '/' + saved.id, 'DELETE', undefined, member._id)).status,
          404,
        );
        assert.equal(await dispatchScheduledMessages(), 0);
        assert.equal(await Message.countDocuments({ conversationId: group._id }), 0);
        assert.equal(await MessageOutbox.countDocuments({ conversationId: group._id }), 0);

        await Promise.all([dispatchScheduledMessages(future), dispatchScheduledMessages(future)]);
        const message = await Message.findOne({ conversationId: group._id }).orFail().lean();
        assert.equal(await Message.countDocuments({ conversationId: group._id }), 1);
        assert.equal(await MessageOutbox.countDocuments({ _id: message._id }), 1);
        assert.equal(message.sequence, 1);
        assert.equal(
          (await Conversation.findById(group._id).orFail()).unreadCounts?.get(member.id),
          1,
        );
        const history = await fixtureJson<{ items: Schedule[] }>(
          await call(path + '?view=history'),
        );
        assert.equal(history.items[0].status, 'sent');
        assert.equal(history.items[0].messageId, String(message._id));
        assert.equal(history.items[0].content, null);
        assert.equal((await call(path + '/' + saved.id, 'DELETE')).status, 409);
      },
    );

    await t.test('cancellation wins or loses atomically against delivery', async () => {
      const path = schedulePath(group._id);
      const cancelled = await item(await schedule(group._id, 'Cancelled before the worker'));
      assert.equal((await call(path + '/' + cancelled.id, 'DELETE')).status, 204);
      assert.equal((await call(path + '/' + cancelled.id, 'DELETE')).status, 204);
      const racing = await item(await schedule(group._id, 'Cancellation race'));
      const [cancelResult] = await Promise.all([
        call(path + '/' + racing.id, 'DELETE'),
        dispatchScheduledMessages(future),
      ]);
      const raceState = await ScheduledMessage.findById(racing.id).orFail();
      if (cancelResult.status === 204) {
        assert.equal(raceState.status, 'cancelled');
        assert.equal(await Message.countDocuments({ content: 'Cancellation race' }), 0);
      } else {
        assert.equal(cancelResult.status, 409);
        assert.equal(raceState.status, 'sent');
        assert.equal(await Message.countDocuments({ content: 'Cancellation race' }), 1);
      }
      assert.equal(await Message.countDocuments({ content: 'Cancelled before the worker' }), 0);
    });

    await t.test(
      'a failed transaction rolls back and a later dispatch retries durably',
      async (caseTest) => {
        const saved = await item(await schedule(group._id, 'Retry after rollback'));
        const before = await Conversation.findById(group._id).orFail();
        const write = caseTest.mock.method(MessageOutbox.prototype, 'save', async () => {
          throw new Error('fixture interrupted the transaction');
        });
        try {
          await dispatchScheduledMessages(future);
        } finally {
          write.mock.restore();
        }
        const pending = await ScheduledMessage.findById(saved.id).orFail();
        assert.equal(pending.status, 'pending');
        assert.equal(pending.attempts, 1);
        assert.ok(requireValue(pending.availableAt) > future);
        assert.equal(await Message.countDocuments({ content: 'Retry after rollback' }), 0);
        assert.equal(
          (await Conversation.findById(group._id).orFail()).messageSequence,
          before.messageSequence,
        );
        await dispatchScheduledMessages(requireValue(pending.availableAt));
        const delivered = await ScheduledMessage.findById(saved.id).orFail();
        assert.equal(delivered.status, 'sent');
        assert.equal(delivered.attempts, 2);
        assert.equal(await MessageOutbox.countDocuments({ _id: delivered.messageId }), 1);
      },
    );

    await t.test(
      'delivery revalidates channel membership, friendship and reply availability',
      async () => {
        const channel = await Conversation.create({
          type: 'group',
          group: { name: 'Private', ownerId: owner._id },
          channel: { groupId: group._id, visibility: 'private', nameKey: 'private' },
          participants: [{ userId: owner._id }, { userId: member._id }],
        });
        const [userA, userB] = getSortedIds(owner.id, member.id);
        await Friend.create({ userA, userB, requester: owner._id, status: 'accepted' });
        const direct = await getOrCreateDirectConversation(owner._id, member._id);
        const original = await Message.create({
          conversationId: group._id,
          senderId: member._id,
          content: 'Reply target',
        });
        const channelSchedule = await item(
          await schedule(channel._id, 'Withdrawn access', member._id),
        );
        const directSchedule = await item(await schedule(direct._id, 'Withdrawn friendship'));
        const reply = await item(
          await call(schedulePath(group._id), 'POST', {
            content: 'Withdrawn reply target',
            clientRequestId: randomUUID(),
            sendAt: future.toISOString(),
            replyToId: original.id,
          }),
        );
        assert.equal(
          (
            await call(`/conversations/${group.id}/channels/${channel.id}`, 'PATCH', {
              action: 'set-members',
              memberIds: [],
            })
          ).status,
          200,
        );
        await blockUserService(member._id, owner.id);
        await Message.updateOne({ _id: original._id }, { $set: { deletedAt: new Date() } });
        await dispatchScheduledMessages(future);
        for (const [scheduled, reason] of [
          [channelSchedule, 'conversation-unavailable'],
          [directSchedule, 'conversation-unavailable'],
          [reply, 'reply-unavailable'],
        ] as const) {
          const job = await ScheduledMessage.findById(scheduled.id).orFail();
          assert.equal(job.status, 'failed');
          assert.equal(job.failureReason, reason);
          assert.equal(await Message.countDocuments({ content: scheduled.content }), 0);
        }
      },
    );
  },
);
