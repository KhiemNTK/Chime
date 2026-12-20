import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Conversation from '#app/models/Conversation';
import Message from '#app/models/Message';
import MessageOutbox from '#app/models/MessageOutbox';
import MessageReport from '#app/models/MessageReport';
import User from '#app/models/User';
import { protectedRoute } from '#app/middlewares/authMiddleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import conversationRoute from '#app/routes/conversationRoute';
import moderationRoute from '#app/routes/moderationRoute';
import { dispatchMessageBatch } from '#app/services/messageOutbox.service';

const port = process.env.CHIME_TEST_MONGO_PORT;

test(
  'members report messages once and moderators record and publish a decision atomically',
  { skip: !port },
  async (t) => {
    assert.match(port, /^\d+$/);
    const database = `chime_moderation_${randomUUID().replaceAll('-', '')}`;
    const secret = randomUUID();
    process.env.ACCESS_TOKEN_SECRET = secret;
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
      [Conversation, Message, MessageOutbox, MessageReport, User].map((model) => model.init()),
    );
    const [sender, reporter, outsider, moderator, secondModerator] = await User.create(
      ['sender', 'reporter', 'outsider', 'moderator', 'reviewer'].map((username, index) => ({
        username,
        email: `${username}@example.test`,
        displayName: username,
        hashedPassword: 'fixture',
        ...(index >= 3 && { role: 'moderator' }),
      })),
    );
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Report fixture' },
      participants: [{ userId: sender._id }, { userId: reporter._id }],
      messageSequence: 2,
    });
    const [earlier, target] = await Message.create(
      [
        { sequence: 1, content: 'Earlier text' },
        { sequence: 2, content: 'Reported text' },
      ].map((message) => ({
        ...message,
        conversationId: group._id,
        senderId: sender._id,
      })),
    );
    await Conversation.updateOne(
      { _id: group._id },
      {
        $set: {
          lastMessage: {
            _id: target.id,
            content: target.content,
            senderId: sender._id,
            createdAt: target.createdAt,
          },
        },
      },
    );

    const app = express();
    app.use(express.json(), protectedRoute);
    app.use('/conversations', conversationRoute);
    app.use('/moderation', moderationRoute);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    const call = async (path, user, method = 'GET', body, role) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ userId: user._id, role }, secret)}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      return {
        status: response.status,
        data: response.status === 204 ? undefined : await response.json(),
      };
    };
    const messagePath = (message) => `/conversations/${group.id}/messages/${message.id}`;
    const reportPath = `${messagePath(target)}/reports`;
    const createReport = (user) =>
      call(reportPath, user, 'POST', { reason: 'spam', details: 'Repeated unsolicited messages' });
    assert.equal((await createReport(outsider)).status, 404);
    assert.equal((await createReport(sender)).status, 400);
    assert.equal(
      (await call('/moderation/reports', reporter, 'GET', undefined, 'moderator')).status,
      403,
    );
    const submissions = await Promise.all([createReport(reporter), createReport(reporter)]);
    assert.deepEqual(submissions.map(({ status }) => status).sort(), [200, 201]);
    assert.equal(submissions[0].data.reportId, submissions[1].data.reportId);
    assert.equal(await MessageReport.countDocuments(), 1);
    const reportId = submissions[0].data.reportId;
    const decision = `/moderation/reports/${reportId}`;
    assert.equal(
      (await call(decision, reporter, 'PATCH', { action: 'remove', note: 'Unauthorized' })).status,
      403,
    );
    const open = await call('/moderation/reports', moderator);
    assert.equal(open.data.reports[0].evidence.content, 'Reported text');
    await Message.updateOne({ _id: target._id }, { $set: { content: 'Later edit', revision: 1 } });

    const resolved = await Promise.all(
      [moderator, secondModerator].map((actor) =>
        call(decision, actor, 'PATCH', { action: 'remove', note: 'Confirmed spam' }),
      ),
    );
    assert.deepEqual(resolved.map(({ status }) => status).sort(), [204, 409]);
    const winner = resolved[0].status === 204 ? moderator : secondModerator;
    assert.equal(
      (await call(decision, winner, 'PATCH', { action: 'remove', note: 'Confirmed spam' })).status,
      204,
    );
    const audit = (await call('/moderation/reports?status=resolved', moderator)).data.reports[0];
    assert.equal(audit.decision.actorId._id, winner.id);
    assert.equal(audit.decision.note, 'Confirmed spam');
    assert.ok(audit.decision.decidedAt);
    assert.equal(audit.evidence.content, 'Reported text');
    assert.equal((await Message.findById(target._id)).content, '');
    assert.ok((await Message.findById(target._id)).deletedAt);
    assert.equal((await Conversation.findById(group._id)).lastMessage.content, 'Message deleted');
    assert.equal(
      await MessageOutbox.countDocuments({ messageId: target._id, kind: 'message-updated' }),
      1,
    );
    const socketEvents = mongoose.connection.db.collection('moderation_test_events');
    await socketEvents.createIndex({ createdAt: 1 });
    assert.equal(await dispatchMessageBatch(socketEvents), 1);
    const event = await socketEvents.findOne();
    assert.equal(event.data.packet.data[0], 'message-updated');
    assert.deepEqual(event.data.opts.rooms, [`user:${sender.id}`, `user:${reporter.id}`]);

    const dismiss = await call(`${messagePath(earlier)}/reports`, reporter, 'POST', {
      reason: 'other',
    });
    assert.equal(
      (
        await call(`/moderation/reports/${dismiss.data.reportId}`, moderator, 'PATCH', {
          action: 'dismiss',
          note: 'No violation',
        })
      ).status,
      204,
    );
    assert.equal((await Message.findById(earlier._id)).content, 'Earlier text');
    assert.equal(
      (await call('/moderation/reports?status=dismissed', moderator)).data.reports[0].decision
        .action,
      'dismiss',
    );
    await User.updateOne({ _id: moderator._id }, { $set: { role: 'member' } });
    assert.equal((await call('/moderation/reports', moderator)).status, 403);
  },
);
