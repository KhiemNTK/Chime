import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import User from '#app/modules/users/user.model';
import {
  getMessageContextService,
  getMessagesService,
} from '#app/modules/messages/message-query.service';
import { getMessagesQuerySchema } from '#app/modules/messages/dto/message-query.dto';

const port = process.env.CHIME_TEST_MONGO_PORT;
test(
  'bidirectional message history preserves sequence order and access boundaries',
  { skip: !port, timeout: 30_000 },
  async (t) => {
    assert.match(port ?? '', /^\d+$/);
    await mongoose.connect(
      `mongodb://127.0.0.1:${port}/chime_history_${randomUUID().replaceAll('-', '')}?serverSelectionTimeoutMS=5000`,
    );
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all([Conversation.init(), Message.init(), User.init()]);
    const user = await User.create({
      username: 'history',
      email: 'history@example.test',
      displayName: 'History fixture',
      hashedPassword: 'fixture',
    });
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'History fixture', ownerId: user._id },
      participants: [{ userId: user._id }],
    });
    const messages = await Message.insertMany(
      Array.from({ length: 140 }, (_, index) => ({
        _id: new mongoose.Types.ObjectId((200_000 - index).toString(16).padStart(24, '0')),
        conversationId: group._id,
        senderId: user._id,
        sequence: index + 1,
        content: `Message ${index + 1}`,
      })),
    );
    const legacy = await Message.create({
      _id: new mongoose.Types.ObjectId('ffffffffffffffffffffffff'),
      conversationId: group._id,
      senderId: user._id,
      content: 'Legacy',
    });
    const sequences = (page: Awaited<ReturnType<typeof getMessagesService>>) =>
      page.messages.map(({ sequence }) => sequence);

    await t.test('default requests keep the existing older-page contract', async () => {
      const latest = await getMessagesService(group.id, 25, undefined, user._id);
      assert.deepEqual(
        sequences(latest),
        Array.from({ length: 25 }, (_, i) => 116 + i),
      );
      const previous = await getMessagesService(group.id, 25, latest.nextCursor!, user._id);
      assert.deepEqual(
        sequences(previous),
        Array.from({ length: 25 }, (_, i) => 91 + i),
      );
    });
    await t.test(
      'forward pages are exclusive, ascending and stable across reversed ObjectIds',
      async () => {
        const first = await getMessagesService(group.id, 25, messages[39]._id, user._id, 'newer');
        assert.deepEqual(
          sequences(first),
          Array.from({ length: 25 }, (_, i) => 41 + i),
        );
        const next = await getMessagesService(group.id, 25, first.nextCursor!, user._id, 'newer');
        assert.deepEqual(
          sequences(next),
          Array.from({ length: 25 }, (_, i) => 66 + i),
        );
        const fromLegacy = await getMessagesService(group.id, 1, legacy._id, user._id, 'newer');
        assert.deepEqual(sequences(fromLegacy), [1]);
        const end = await getMessagesService(group.id, 25, messages.at(-1)!._id, user._id, 'newer');
        assert.equal(end.messages.length, 0);
        assert.equal(end.nextCursor, null);
      },
    );
    await t.test('context returns independent older and newer cursors', async () => {
      const context = await getMessageContextService(group.id, messages[69]._id, user._id);
      assert.equal(context.messages.length, 25);
      assert.equal(String(context.olderCursor), messages[57].id);
      assert.equal(String(context.newerCursor), messages[81].id);
      const first = await getMessageContextService(group.id, legacy._id, user._id);
      assert.equal(first.olderCursor, null);
      const last = await getMessageContextService(group.id, messages.at(-1)!._id, user._id);
      assert.equal(last.newerCursor, null);
    });
    await t.test('foreign anchors and invalid directions are rejected', async () => {
      await assert.rejects(
        getMessagesService(group.id, 25, new mongoose.Types.ObjectId(), user._id, 'newer'),
        { status: 404 },
      );
      await assert.rejects(getMessagesService(group.id, 25, undefined, user._id, 'newer'), {
        status: 400,
      });
      assert.equal(getMessagesQuerySchema.safeParse({ direction: 'newer' }).success, false);
      assert.equal(
        getMessagesQuerySchema.safeParse({ direction: 'sideways', cursor: messages[0].id }).success,
        false,
      );
    });
    await t.test('removed members cannot page in either direction or open context', async () => {
      await Conversation.updateOne({ _id: group._id }, { $set: { participants: [] } });
      for (const direction of ['older', 'newer'] as const)
        await assert.rejects(
          getMessagesService(group.id, 25, messages[50]._id, user._id, direction),
          { status: 403 },
        );
      await assert.rejects(getMessageContextService(group.id, messages[50]._id, user._id), {
        status: 403,
      });
    });
  },
);
