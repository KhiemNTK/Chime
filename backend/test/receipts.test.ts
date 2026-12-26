import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { createFixtureSession, fixtureJson, fixtureOrigin } from './fixtures.js';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { issueAccessToken } from '#app/modules/auth/access-token';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import conversationRoutes from '#app/modules/conversations/conversation.routes';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import MessageReceipt from '#app/modules/messages/message-receipt.model';
import Session from '#app/modules/auth/session.model';
import User from '#app/modules/users/user.model';
import { getMessagesService } from '#app/modules/messages/message-query.service';
import type { MessageReceiptsChanged } from '#app/modules/messages/dto/message-receipt.dto';

const port = process.env.CHIME_TEST_MONGO_PORT;
test(
  'device acknowledgements are durable, exact and monotonic',
  { skip: !port, timeout: 30_000 },
  async (t) => {
    assert.match(port ?? '', /^\d+$/);
    const name = 'chime_receipts_' + randomUUID().replaceAll('-', '');
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${name}?serverSelectionTimeoutMS=5000`);
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all(
      [Conversation, Message, MessageReceipt, Session, User].map((model) => model.init()),
    );
    const [sender, recipient, outsider] = await User.create(
      ['sender', 'recipient', 'outsider'].map((username) => ({
        username,
        email: username + '@example.test',
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    const firstDevice = await createFixtureSession(recipient._id);
    const secondDevice = await createFixtureSession(recipient._id);
    const foreignSession = await createFixtureSession(outsider._id);
    const conversation = await Conversation.create({
      type: 'group',
      group: { name: 'Device fixture', ownerId: sender._id },
      participants: [{ userId: sender._id }, { userId: recipient._id }],
      messageSequence: 2,
      seenBy: [sender._id],
      unreadCounts: { [recipient.id]: 2 },
    });
    const messages = await Message.create(
      [1, 2].map((sequence) => ({
        conversationId: conversation._id,
        senderId: sender._id,
        content: 'Receipt fixture ' + sequence,
        sequence,
      })),
    );
    await Conversation.updateOne(
      { _id: conversation._id },
      {
        $set: {
          lastMessage: { _id: messages[1].id, content: messages[1].content, senderId: sender._id },
        },
      },
    );
    const app = express();
    app.use(express.json(), protectedRoute);
    app.use('/conversations', conversationRoutes);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    const call = (body: object, session = firstDevice, user = recipient) =>
      fetch(fixtureOrigin(server) + '/conversations/' + conversation.id + '/receipts', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + issueAccessToken(user._id, session._id),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const events = mongoose.connection.db!.collection('socket_events');

    await t.test(
      'delivery acknowledges exact messages and retries do not publish duplicate receipts',
      async () => {
        const responses = await Promise.all([
          call({ deliveredIds: [messages[1].id] }),
          call({ deliveredIds: [messages[1].id] }),
        ]);
        assert.deepEqual(
          responses.map(({ status }) => status),
          [200, 200],
        );
        assert.equal(responses[0].headers.get('cache-control'), 'no-store');
        assert.equal(await MessageReceipt.countDocuments(), 1);
        assert.equal(await events.countDocuments(), 1);
        const page = await getMessagesService(conversation._id, 50, undefined, sender._id);
        assert.deepEqual(page.messages[0].receipts?.deliveredTo, []);
        assert.deepEqual(page.messages[1].receipts?.deliveredTo, [recipient.id]);
        assert.deepEqual(page.messages[1].receipts?.readBy, []);
        assert.equal(
          (await Conversation.findById(conversation._id).orFail()).unreadCounts?.get(recipient.id),
          2,
        );
      },
    );

    await t.test(
      'different devices persist separately and a read supersedes delivery for the account',
      async () => {
        const read = await call({ readIds: [messages[0].id, messages[1].id] }, secondDevice);
        assert.equal(read.status, 200);
        const data = await fixtureJson<MessageReceiptsChanged>(read);
        assert.equal(JSON.stringify(data).includes(secondDevice.id), false);
        assert.ok(
          data.receipts.every(
            ({ deliveredTo, readBy }) => deliveredTo.length === 1 && readBy[0] === recipient.id,
          ),
        );
        assert.equal(await MessageReceipt.countDocuments({ messageId: messages[1]._id }), 2);
        const before = await MessageReceipt.findOne({
          sessionId: secondDevice._id,
          messageId: messages[1]._id,
        })
          .orFail()
          .lean();
        const count = await events.countDocuments();
        assert.equal((await call({ deliveredIds: [messages[1].id] }, secondDevice)).status, 200);
        assert.equal((await call({ readIds: [messages[1].id] }, secondDevice)).status, 200);
        assert.equal(await events.countDocuments(), count);
        const after = await MessageReceipt.findById(before._id).orFail().lean();
        assert.deepEqual(after.readAt, before.readAt);
        const page = await getMessagesService(conversation._id, 50, undefined, sender._id);
        assert.deepEqual(page.messages[1].receipts?.readBy, [recipient.id]);
        assert.equal(
          (await Conversation.findById(conversation._id).orFail()).unreadCounts?.get(recipient.id),
          0,
        );
      },
    );

    await t.test(
      'receipt and publication roll back together when the transport write fails',
      async (caseTest) => {
        const original = mongoose.mongo.Collection.prototype.insertMany;
        const injected = caseTest.mock.method(
          mongoose.mongo.Collection.prototype,
          'insertMany',
          async function (this: mongoose.mongo.Collection, ...args: Parameters<typeof original>) {
            if (this.collectionName === 'socket_events')
              throw new Error('Fixture transport write failure');
            return original.apply(this, args);
          },
        );
        try {
          assert.equal((await call({ deliveredIds: [messages[0].id] })).status, 500);
        } finally {
          injected.mock.restore();
        }
        assert.equal(
          await MessageReceipt.countDocuments({
            messageId: messages[0]._id,
            sessionId: firstDevice._id,
          }),
          0,
        );
        assert.equal((await call({ deliveredIds: [messages[0].id] })).status, 200);
        assert.equal(
          await MessageReceipt.countDocuments({
            messageId: messages[0]._id,
            sessionId: firstDevice._id,
          }),
          1,
        );
      },
    );

    await t.test(
      'foreign messages, forged device IDs and revoked sessions cannot acknowledge',
      async () => {
        assert.equal(
          (await call({ deliveredIds: [messages[0].id] }, foreignSession, outsider)).status,
          404,
        );
        assert.equal(
          (await call({ deliveredIds: [new mongoose.Types.ObjectId().toHexString()] })).status,
          404,
        );
        assert.equal(
          (await call({ deliveredIds: [messages[0].id], sessionId: secondDevice.id })).status,
          400,
        );
        assert.equal((await call({ deliveredIds: [] })).status, 400);
        const total = await MessageReceipt.countDocuments();
        await Session.deleteOne({ _id: firstDevice._id });
        assert.equal((await call({ deliveredIds: [messages[0].id] })).status, 403);
        assert.equal(await MessageReceipt.countDocuments(), total);
        await Conversation.updateOne(
          { _id: conversation._id },
          { $pull: { participants: { userId: recipient._id } } },
        );
        assert.equal((await call({ readIds: [messages[0].id] }, secondDevice)).status, 404);
      },
    );
  },
);
