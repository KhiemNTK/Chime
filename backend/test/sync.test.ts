import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { createFixtureSession, fixtureJson, fixtureOrigin } from './fixtures.js';
import { issueAccessToken } from '#app/modules/auth/access-token';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import conversationRoutes from '#app/modules/conversations/conversation.routes';
import Conversation from '#app/modules/conversations/conversation.model';
import ConversationChange from '#app/modules/sync/conversation-change.model';
import { syncConversation } from '#app/modules/sync/conversation-sync.service';
import { recordConversationChange } from '#app/modules/sync/conversation-change.service';
import { processMessageCreation } from '#app/modules/messages/message-presentation';
import { mutateMessage } from '#app/modules/messages/message-mutation.service';
import { acknowledgeMessages } from '#app/modules/messages/message-receipt.service';
import { markAsSeenService } from '#app/modules/conversations/conversation.service';
import { updateGroup } from '#app/modules/conversations/group.service';
import { createChannel, updateChannel } from '#app/modules/channels/channel.service';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import MessageReceipt from '#app/modules/messages/message-receipt.model';
import User from '#app/modules/users/user.model';
import type { MessageDocument } from '#app/types/database';

const port = process.env.CHIME_TEST_MONGO_PORT;
test(
  'incremental conversation sync repairs offline changes with durable cursors',
  { skip: !port, timeout: 30_000 },
  async (t) => {
    assert.match(port ?? '', /^\d+$/);
    const database = 'chime_sync_' + randomUUID().replaceAll('-', '');
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`);
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all(
      [Conversation, ConversationChange, Message, MessageOutbox, MessageReceipt, User].map(
        (model) => model.init(),
      ),
    );
    const [owner, member, outsider] = await User.create(
      ['owner', 'member', 'outsider'].map((username) => ({
        username,
        email: username + '@example.test',
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    const ownerSession = await createFixtureSession(owner._id);
    const memberSession = await createFixtureSession(member._id);
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Sync fixture', ownerId: owner._id },
      participants: [owner, member].map(({ _id }) => ({ userId: _id })),
    });
    const send = (content: string) =>
      mongoose.connection.transaction(async (session) => {
        const conversation = await Conversation.findById(group._id).session(session).orFail();
        return processMessageCreation(conversation, owner._id, content, session, randomUUID());
      });
    const initialMessages: MessageDocument[] = [];
    for (let index = 0; index < 55; index++)
      initialMessages.push((await send('Before offline ' + index)).message);
    const baseline = await syncConversation(group.id, member._id);
    assert.equal(baseline.mode, 'snapshot');
    assert.equal(baseline.messages.length, 50);
    assert.ok('nextHistoryCursor' in baseline && baseline.nextHistoryCursor);
    let cursor = baseline.cursor;

    await t.test('a cursor ahead of the server resets to a safe snapshot', async () => {
      const reset = await syncConversation(group.id, member._id, `v1:${group.id}:999999`);
      assert.equal(reset.mode, 'snapshot');
      assert.equal(reset.cursor, baseline.cursor);
      await assert.rejects(syncConversation(group.id, member._id, `v2:${group.id}:0`), {
        status: 400,
      });
    });

    await t.test(
      'an edit or deletion older than the last cached message is returned as a tombstone',
      async () => {
        const edited = initialMessages[10];
        const deleted = initialMessages[11];
        await mutateMessage(group._id, edited._id, owner._id, {
          revision: 0,
          content: 'Edited while offline',
        });
        await mutateMessage(group._id, deleted._id, owner._id, { revision: 0 });
        const sent = (await send('New while offline')).message;
        const delta = await syncConversation(group.id, member._id, cursor);
        assert.equal(delta.mode, 'delta');
        assert.deepEqual(
          delta.messages.map(({ _id }) => String(_id)),
          [sent.id],
        );
        assert.equal(
          delta.updates.find(({ _id }) => String(_id) === edited.id)?.content,
          'Edited while offline',
        );
        const tombstone = delta.updates.find(({ _id }) => String(_id) === deleted.id);
        assert.ok(tombstone?.deletedAt);
        assert.equal(tombstone?.content, '');
        assert.equal(tombstone?.attachment, undefined);
        const replay = await syncConversation(group.id, member._id, cursor);
        assert.equal(replay.cursor, delta.cursor);
        assert.deepEqual(replay.updates, delta.updates);
        cursor = delta.cursor;
      },
    );

    await t.test(
      'delivery and read changes plus current counters are restored after reconnect',
      async () => {
        const last = await Message.findOne({ conversationId: group._id })
          .sort({ sequence: -1 })
          .orFail();
        await acknowledgeMessages(group._id, member._id, memberSession.id, {
          deliveredIds: [],
          readIds: [last.id],
        });
        const delta = await syncConversation(group.id, member._id, cursor);
        assert.ok(
          delta.receipts.some(
            (item) => item.messageId === last.id && item.readBy.includes(member.id),
          ),
        );
        assert.equal(delta.conversation.unreadCounts[member.id], 0);
        cursor = delta.cursor;
        const empty = await syncConversation(group.id, owner._id, cursor);
        assert.equal(empty.mode, 'delta');
        assert.equal(empty.messages.length, 0);
        assert.equal(empty.updates.length, 0);
        assert.equal(empty.receipts.length, 0);
        assert.equal(empty.cursor, cursor);
      },
    );

    await t.test(
      'the checkpoint never skips concurrent transactions or advances after rollback',
      async () => {
        const before = await Conversation.findById(group._id).select('+syncVersion').orFail();
        await assert.rejects(
          mongoose.connection.transaction(async (session) => {
            await recordConversationChange(group._id, 'state', session);
            throw new Error('Fixture interrupted before commit');
          }),
        );
        const after = await Conversation.findById(group._id).select('+syncVersion').orFail();
        assert.equal(after.syncVersion, before.syncVersion);
        const earliest = cursor;
        await Promise.all([send('Concurrent A'), send('Concurrent B')]);
        const delta = await syncConversation(group.id, member._id, earliest);
        assert.deepEqual(
          new Set(delta.messages.map(({ content }) => content)),
          new Set(['Concurrent A', 'Concurrent B']),
        );
        cursor = delta.cursor;
      },
    );

    await t.test(
      'paging is stable and expired journals trigger a bounded replacement snapshot',
      async () => {
        await mongoose.connection.transaction(async (session) => {
          await recordConversationChange(
            group._id,
            'receipt',
            session,
            initialMessages.map(({ _id }) => _id),
          );
          await recordConversationChange(
            group._id,
            'receipt',
            session,
            initialMessages.map(({ _id }) => _id),
          );
        });
        const head = await syncConversation(group.id, member._id, cursor);
        assert.equal(head.hasMore, true);
        const tail = await syncConversation(group.id, member._id, head.cursor);
        assert.equal(tail.hasMore, false);
        assert.notEqual(head.cursor, tail.cursor);
        const last = await ConversationChange.findOne({ conversationId: group._id })
          .sort({ version: -1 })
          .orFail();
        await ConversationChange.updateOne({ _id: last._id }, { $set: { expiresAt: new Date(0) } });
        const missingTail = await syncConversation(group.id, member._id, head.cursor);
        assert.equal(missingTail.mode, 'snapshot');
        await ConversationChange.deleteMany({ conversationId: group._id });
        const expired = await syncConversation(group.id, member._id, cursor);
        assert.equal(expired.mode, 'snapshot');
        assert.equal(expired.messages.length, 50);
        cursor = expired.cursor;
      },
    );

    await t.test(
      'channel changes invalidate the parent directory and recheck private access',
      async () => {
        const { channel } = await createChannel(group._id, owner._id, {
          visibility: 'private',
          name: 'Private sync',
          memberIds: [member.id],
        });
        const parent = await syncConversation(group.id, member._id);
        const child = await syncConversation(channel.id, member._id);
        await updateChannel(group._id, channel.id, owner._id, {
          action: 'set-members',
          memberIds: [],
        });
        const updated = await syncConversation(group.id, member._id, parent.cursor);
        assert.equal(updated.mode, 'delta');
        assert.equal(updated.stateChanged, true);
        await assert.rejects(syncConversation(channel.id, member._id, child.cursor), {
          status: 404,
        });
      },
    );

    await t.test(
      'REST rejects another conversation cursor and revocation removes sync access',
      async () => {
        const app = express();
        app.use(express.json(), protectedRoute);
        app.use('/conversations', conversationRoutes);
        app.use(globalErrorHandler);
        const server = app.listen(0, '127.0.0.1');
        t.after(() => new Promise((resolve) => server.close(resolve)));
        await once(server, 'listening');
        const headers = {
          Authorization: 'Bearer ' + issueAccessToken(owner._id, ownerSession._id),
        };
        const response = await fetch(
          fixtureOrigin(server) + '/conversations/' + group.id + '/sync?cursor=' + cursor,
          { headers },
        );
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal((await fixtureJson<{ mode: string }>(response)).mode, 'delta');
        await assert.rejects(
          syncConversation(group.id, owner._id, `v1:${new mongoose.Types.ObjectId()}:0`),
          { status: 400 },
        );
        await assert.rejects(syncConversation(group.id, outsider._id, cursor), { status: 404 });
        await assert.rejects(markAsSeenService(group.id, outsider._id), { status: 403 });
        await updateGroup(group._id, owner._id, { action: 'remove-member', memberId: member.id });
        await assert.rejects(syncConversation(group.id, member._id, cursor), { status: 404 });
      },
    );
  },
);
