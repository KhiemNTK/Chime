import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Conversation from '#app/models/Conversation';
import Friend from '#app/models/Friend';
import Message from '#app/models/Message';
import MessageOutbox from '#app/models/MessageOutbox';
import Post from '#app/models/Post';
import PostComment from '#app/models/PostComment';
import User from '#app/models/User';
import { protectedRoute } from '#app/middlewares/authMiddleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import feedRoute from '#app/routes/feedRoute';
import messageRoute from '#app/routes/messageRoute';
import conversationRoute from '#app/routes/conversationRoute';
import { dispatchMessageBatch } from '#app/services/messageOutbox.service';

const port = process.env.CHIME_TEST_MONGO_PORT;

test(
  'friends-only feed rechecks access for posts, comments and shared chat links',
  { skip: !port },
  async (t) => {
    assert.match(port, /^\d+$/);
    const database = `chime_feed_${randomUUID().replaceAll('-', '')}`;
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
      [Conversation, Friend, Message, MessageOutbox, Post, PostComment, User].map((model) =>
        model.init(),
      ),
    );

    const [author, friend, outsider] = await User.create(
      ['author', 'friend', 'outsider'].map((username) => ({
        username,
        email: `${username}@example.test`,
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    const relationship = async (a, b) =>
      Friend.create({ userA: a._id, userB: b._id, requester: a._id, status: 'accepted' });
    const friends = await relationship(author, friend);
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Share fixture' },
      participants: [{ userId: friend._id }, { userId: outsider._id }],
    });
    const app = express();
    app.use(express.json(), protectedRoute);
    app.use('/posts', feedRoute);
    app.use('/messages', messageRoute);
    app.use('/conversations', conversationRoute);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');

    const call = async (path, user, method = 'GET', body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ userId: user._id }, secret)}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      return {
        status: response.status,
        cache: response.headers.get('cache-control'),
        data: response.status === 204 ? undefined : await response.json(),
      };
    };

    const publication = { content: 'Private friends-only text', clientRequestId: randomUUID() };
    const published = await Promise.all([
      call('/posts', author, 'POST', publication),
      call('/posts', author, 'POST', publication),
    ]);
    assert.deepEqual(published.map(({ status }) => status).sort(), [200, 201]);
    const post = published[0].data.post;
    assert.equal(published[1].data.post._id, post._id);
    assert.equal(post.clientRequestId, undefined);
    const postPath = `/posts/${post._id}`;
    const listed = await call('/posts', friend);
    assert.equal(listed.cache, 'no-store');
    assert.deepEqual(
      listed.data.items.map(({ _id }) => _id),
      [post._id],
    );
    assert.equal((await call(postPath, friend)).status, 200);
    assert.equal((await call(postPath, outsider)).status, 404);
    assert.equal((await call('/posts', outsider)).data.items.length, 0);
    const comment = { content: 'Comment from a friend', clientRequestId: randomUUID() };
    assert.equal((await call(`${postPath}/comments`, outsider, 'POST', comment)).status, 404);
    assert.equal((await call(`${postPath}/comments`, friend, 'POST', comment)).status, 201);
    assert.equal((await call(`${postPath}/comments`, friend, 'POST', comment)).status, 200);
    assert.equal((await call(`${postPath}/comments`, author)).data.items.length, 1);

    const share = {
      conversationId: group.id,
      sharedPostId: post._id,
      clientMessageId: randomUUID(),
    };
    assert.equal((await call('/messages/group', outsider, 'POST', share)).status, 404);
    const shared = await call('/messages/group', friend, 'POST', share);
    assert.equal(shared.status, 201);
    assert.equal(shared.data.message.content, '');
    assert.equal(shared.data.message.sharedPostId, post._id);
    const bus = mongoose.connection.db.collection('feed_socket_events');
    await bus.createIndex({ createdAt: 1 });
    assert.equal(await dispatchMessageBatch(bus), 1);
    assert.ok(!JSON.stringify(await bus.findOne()).includes(publication.content));
    const history = (await call(`/conversations/${group.id}/messages`, outsider)).data.messages;
    assert.equal(history[0].sharedPostId, post._id);
    assert.ok(!JSON.stringify(history).includes(publication.content));

    await Friend.deleteOne({ _id: friends._id });
    assert.equal((await call(postPath, friend)).status, 404);
    assert.equal((await call(`${postPath}/comments`, friend)).status, 404);
    assert.equal((await call('/posts', friend)).data.items.length, 0);
    await relationship(author, friend);
    await Friend.updateOne(
      { userA: friends.userA, userB: friends.userB },
      { $set: { status: 'blocked', blockedBy: author._id } },
    );
    assert.equal((await call(postPath, friend)).status, 404);
    assert.equal(
      (await call('/messages/group', friend, 'POST', { ...share, clientMessageId: randomUUID() }))
        .status,
      404,
    );
    assert.equal((await call('/messages/group', friend, 'POST', share)).status, 200);
    assert.equal((await call(postPath, outsider, 'DELETE')).status, 404);
    assert.equal((await call(postPath, author, 'DELETE')).status, 204);
    assert.equal((await call(`${postPath}/comments`, author)).status, 404);
    assert.equal((await Post.findById(post._id)).content, undefined);

    await relationship(author, outsider);
    await relationship(friend, outsider);
    const mutual = (
      await call('/posts', outsider, 'POST', {
        content: 'Mutual friend post',
        clientRequestId: randomUUID(),
      })
    ).data.post;
    const mutualComments = `/posts/${mutual._id}/comments`;
    assert.equal((await call(mutualComments, friend, 'POST', comment)).status, 201);
    assert.equal((await call(mutualComments, outsider)).data.items.length, 1);
    assert.equal((await call(mutualComments, author)).data.items.length, 0);

    await Post.insertMany(
      Array.from({ length: 21 }, (_, index) => ({
        authorId: outsider._id,
        content: `Feed fixture ${index}`,
        clientRequestId: randomUUID(),
      })),
    );
    const firstPage = (await call('/posts', author)).data;
    const nextPage = (await call(`/posts?cursor=${firstPage.nextCursor}`, author)).data;
    assert.equal(firstPage.items.length, 20);
    assert.equal(nextPage.items.length, 2);
    assert.equal(nextPage.nextCursor, null);
    assert.equal(new Set([...firstPage.items, ...nextPage.items].map(({ _id }) => _id)).size, 22);
  },
);
