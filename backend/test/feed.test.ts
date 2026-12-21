import { createFixtureSessionIds, fixtureOrigin, fixtureJson, requireValue } from './fixtures.js';
import type { FixtureUser } from './fixtures.js';
import { database as mongoDatabase } from '#app/libs/db';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import Post from '#app/modules/feed/post.model';
import PostComment from '#app/modules/feed/post-comment.model';
import User from '#app/modules/users/user.model';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import feedRoute from '#app/modules/feed/feed.routes';
import messageRoute from '#app/modules/messages/message.routes';
import conversationRoute from '#app/modules/conversations/conversation.routes';
import { dispatchMessageBatch } from '#app/modules/messages/message-outbox.service';

type PostResponse = { _id: string; clientRequestId?: string };
type SharedMessage = { content: string; sharedPostId: string };
type FeedFixtureResponse = {
  post: PostResponse;
  items: PostResponse[];
  message: SharedMessage;
  messages: SharedMessage[];
  nextCursor: string | null;
};

const port = process.env.CHIME_TEST_MONGO_PORT;

test(
  'friends-only feed rechecks access for posts, comments and shared chat links',
  { skip: !port },
  async (t) => {
    assert.ok(port);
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
    const relationship = async (a: FixtureUser, b: FixtureUser) =>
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
    const sessionFor = await createFixtureSessionIds([author._id, friend._id, outsider._id]);

    const call = async (path: string, user: FixtureUser, method = 'GET', body?: object) => {
      const response = await fetch(`${fixtureOrigin(server)}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ userId: user._id, sid: sessionFor(user._id) }, secret)}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      return {
        status: response.status,
        cache: response.headers.get('cache-control'),
        data:
          response.status === 204 ? undefined : await fixtureJson<FeedFixtureResponse>(response),
      };
    };

    const publication = { content: 'Private friends-only text', clientRequestId: randomUUID() };
    const published = await Promise.all([
      call('/posts', author, 'POST', publication),
      call('/posts', author, 'POST', publication),
    ]);
    assert.deepEqual(published.map(({ status }) => status).sort(), [200, 201]);
    const post = requireValue(published[0].data).post;
    assert.equal(published[1].data?.post._id, post._id);
    assert.equal(post.clientRequestId, undefined);
    const postPath = `/posts/${post._id}`;
    const listed = await call('/posts', friend);
    assert.equal(listed.cache, 'no-store');
    assert.deepEqual(
      listed.data?.items.map(({ _id }) => _id),
      [post._id],
    );
    assert.equal((await call(postPath, friend)).status, 200);
    assert.equal((await call(postPath, outsider)).status, 404);
    assert.equal((await call('/posts', outsider)).data?.items.length, 0);
    const comment = { content: 'Comment from a friend', clientRequestId: randomUUID() };
    assert.equal((await call(`${postPath}/comments`, outsider, 'POST', comment)).status, 404);
    assert.equal((await call(`${postPath}/comments`, friend, 'POST', comment)).status, 201);
    assert.equal((await call(`${postPath}/comments`, friend, 'POST', comment)).status, 200);
    assert.equal((await call(`${postPath}/comments`, author)).data?.items.length, 1);

    const share = {
      conversationId: group.id,
      sharedPostId: post._id,
      clientMessageId: randomUUID(),
    };
    assert.equal((await call('/messages/group', outsider, 'POST', share)).status, 404);
    const shared = await call('/messages/group', friend, 'POST', share);
    assert.equal(shared.status, 201);
    assert.equal(shared.data?.message.content, '');
    assert.equal(shared.data?.message.sharedPostId, post._id);
    const bus = mongoDatabase().collection('feed_socket_events');
    await bus.createIndex({ createdAt: 1 });
    assert.equal(await dispatchMessageBatch(bus), 1);
    assert.ok(!JSON.stringify(await bus.findOne()).includes(publication.content));
    const history = (await call(`/conversations/${group.id}/messages`, outsider)).data?.messages;
    assert.equal(history?.[0].sharedPostId, post._id);
    assert.ok(!JSON.stringify(history).includes(publication.content));

    await Friend.deleteOne({ _id: friends._id });
    assert.equal((await call(postPath, friend)).status, 404);
    assert.equal((await call(`${postPath}/comments`, friend)).status, 404);
    assert.equal((await call('/posts', friend)).data?.items.length, 0);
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
    assert.equal((await Post.findById(post._id).orFail()).content, undefined);

    await relationship(author, outsider);
    await relationship(friend, outsider);
    const mutual = (
      await call('/posts', outsider, 'POST', {
        content: 'Mutual friend post',
        clientRequestId: randomUUID(),
      })
    ).data?.post;
    assert.ok(mutual);
    const mutualComments = `/posts/${mutual._id}/comments`;
    assert.equal((await call(mutualComments, friend, 'POST', comment)).status, 201);
    assert.equal((await call(mutualComments, outsider)).data?.items.length, 1);
    assert.equal((await call(mutualComments, author)).data?.items.length, 0);

    await Post.insertMany(
      Array.from({ length: 21 }, (_, index) => ({
        authorId: outsider._id,
        content: `Feed fixture ${index}`,
        clientRequestId: randomUUID(),
      })),
    );
    const firstPage = requireValue((await call('/posts', author)).data);
    const nextPage = requireValue(
      (await call(`/posts?cursor=${firstPage.nextCursor}`, author)).data,
    );
    assert.equal(firstPage.items.length, 20);
    assert.equal(nextPage.items.length, 2);
    assert.equal(nextPage.nextCursor, null);
    assert.equal(new Set([...firstPage.items, ...nextPage.items].map(({ _id }) => _id)).size, 22);
  },
);
