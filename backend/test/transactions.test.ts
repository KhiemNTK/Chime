import {
  getMessageContextService,
  getMessagesService,
  searchMessagesService,
} from '#app/modules/messages/message-query.service';
import { searchMessagesQuerySchema } from '#app/modules/messages/dto/message-query.dto';
import type { GroupMessageSearchPage } from '#app/modules/messages/dto/message-query.dto';
import type { Response as ExpressResponse } from 'express';
import type { FilterQuery, Types } from 'mongoose';
import type { MessageRecord } from '#app/types/database';
import {
  createFixtureSessionIds,
  fixtureOrigin,
  fixtureJson,
  fixtureRequest,
  invokeHandler,
  requireValue,
} from './fixtures.js';
import type { FixtureUser } from './fixtures.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { sendGroupMessage } from '#app/modules/messages/message.controller';
import {
  createConversation,
  manageGroup,
} from '#app/modules/conversations/conversation.controller';
import { io } from '#app/socket/index';
import { connectDB, database as mongoDatabase } from '#app/libs/db';
import Conversation from '#app/modules/conversations/conversation.model';
import AttachmentUpload from '#app/modules/attachments/attachment-upload.model';
import Friend from '#app/modules/friends/friend.model';
import FriendRequest from '#app/modules/friends/friend-request.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import Session from '#app/modules/auth/session.model';
import User from '#app/modules/users/user.model';
import { refreshTokenService, signOutService } from '#app/modules/auth/auth.service';
import {
  getConversationsService,
  getConversationService,
} from '#app/modules/conversations/conversation.service';
import { getConversationsQuerySchema } from '#app/modules/conversations/dto/conversation.dto';
import { checkGroupFriendship } from '#app/modules/friends/friend.middleware';
import {
  acceptFriendRequestService,
  blockUserService,
  declineFriendRequestService,
  sendFriendRequestService,
} from '#app/modules/friends/friend.service';
import { hashRefreshToken, migrateLegacyRefreshTokens } from '#app/modules/auth/session.service';
import { dispatchMessageBatch } from '#app/modules/messages/message-outbox.service';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import friendRoute from '#app/modules/friends/friend.routes';
import conversationRoute from '#app/modules/conversations/conversation.routes';
import messageRoute from '#app/modules/messages/message.routes';
import userRoute from '#app/modules/users/user.routes';
import type { ChannelSummary } from '#app/modules/channels/dto/channel.dto';

type EntityIdObject = Types.ObjectId;
type PublicFriend = { _id: string; username: string; displayName: string };
type FriendFixtureResponse = {
  user: PublicFriend | null;
  request: { _id: string };
  received: { from: PublicFriend }[];
  sent: { to: PublicFriend }[];
  formattedFriends: PublicFriend[];
};
type AttachmentFixtureResponse = {
  attachmentId: string;
  fields: Record<string, string>;
  url: string;
  message: {
    _id: string;
    attachment?: unknown;
    deletedAttachmentId?: unknown;
    sendFingerprint?: unknown;
  };
};

const port = process.env.CHIME_TEST_MONGO_PORT;

test('production flows on a local MongoDB replica set', { skip: !port }, async (t) => {
  assert.ok(port);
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
    [
      AttachmentUpload,
      Conversation,
      Friend,
      FriendRequest,
      Message,
      MessageOutbox,
      Session,
      User,
    ].map((model) => model.init()),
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
    'conversation pages keep a stable order across equal and null timestamps',
    async () => {
      const timestamp = new Date('2026-01-01T00:00:00.000Z');
      const groups = await Conversation.create(
        [null, null, timestamp, timestamp, new Date(timestamp.getTime() + 1)].map(
          (lastMessageAt) => ({
            type: 'group',
            group: { name: 'Pagination fixture', createdBy: first },
            participants: [first, second, third].map((userId) => ({ userId })),
            lastMessageAt,
            seenBy: [second],
            unreadCounts: { [String(first)]: 2, [String(second)]: 7 },
            lastMessage: {
              _id: String(new mongoose.Types.ObjectId()),
              senderId: second,
              content: 'Preview',
            },
          }),
        ),
      );
      const pages: Awaited<ReturnType<typeof getConversationsService>>['conversations'] = [];
      let cursor: string | null | undefined;
      do {
        const query = getConversationsQuerySchema.parse({ limit: '2', cursor });
        const page = await getConversationsService(first, query.limit, query.cursor);
        pages.push(...page.conversations);
        cursor = page.nextCursor;
      } while (cursor);

      const expected = [groups[4], groups[3], groups[2], groups[1], groups[0]].map((item) =>
        String(item._id),
      );
      assert.deepEqual(
        pages.map((item) => String(item._id)),
        expected,
      );
      assert.deepEqual(pages[0].unreadCounts, { [String(first)]: 2 });
      assert.equal(pages[0].lastMessage?.sender.displayName, 'second');
      assert.ok(pages[0].seenBy[0].equals(second));

      const conversation = await getConversationService(first, groups[0]._id);
      assert.ok(conversation._id.equals(groups[0]._id));
      await assert.rejects(getConversationService(new mongoose.Types.ObjectId(), groups[0]._id), {
        status: 404,
      });
      assert.equal(
        await Conversation.collection.indexExists('participants.userId_1_lastMessageAt_-1__id_-1'),
        true,
      );
    },
  );

  await t.test(
    'opposite invites leave one pending request and acceptance can be retried',
    async (caseTest) => {
      const requests = await Promise.allSettled([
        sendFriendRequestService(first, String(second)),
        sendFriendRequestService(second, String(first)),
      ]);
      const created = requests.find((result) => result.status === 'fulfilled');
      assert.equal(requests.filter((result) => result.status === 'fulfilled').length, 1);
      assert.equal(
        requireValue(requests.find((result) => result.status === 'rejected')).reason.status,
        409,
      );
      assert.equal(await FriendRequest.countDocuments({ status: 'pending' }), 1);

      const { _id: requestId, to: recipientId, from: senderId } = requireValue(created).value;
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
    const send = async (senderId: EntityIdObject, content: string) => {
      const result = await invokeHandler<{ message: { _id: EntityIdObject } }>(sendGroupMessage, {
        user: { _id: senderId },
        body: { conversationId: String(conversation._id), content },
      });
      assert.equal(result.status, 201);
      return result.body.message;
    };
    const messages = await Promise.all([
      send(first, 'First message'),
      send(second, 'Second message'),
    ]);
    const stored = await Conversation.findById(conversation._id).orFail();
    assert.equal(await Message.countDocuments({ conversationId: conversation._id }), 2);
    assert.equal(stored.unreadCounts?.get(String(third)), 2);
    assert.ok(messages.some((message) => String(message._id) === stored.lastMessage?._id));
  });

  await t.test(
    'group friendship checks query both sides of the pair in one read',
    async (caseTest) => {
      const center = new mongoose.Types.ObjectId('200000000000000000000000');
      const left = new mongoose.Types.ObjectId('100000000000000000000000');
      const right = new mongoose.Types.ObjectId('300000000000000000000000');
      await Friend.create([
        { userA: left, userB: center, requester: left, status: 'accepted' },
        { userA: center, userB: right, requester: center, status: 'accepted' },
      ]);
      const find = caseTest.mock.method(Friend, 'find', Friend.find);
      const next = caseTest.mock.fn();
      await checkGroupFriendship(
        fixtureRequest({
          user: { _id: center },
          body: { type: 'group', memberIds: [String(left), String(right)] },
        }),
        {} as ExpressResponse,
        next,
      );
      assert.equal(next.mock.callCount(), 1);
      assert.equal(find.mock.callCount(), 1);
    },
  );

  await t.test(
    'authenticated users can find, decline and accept a friend request',
    async (caseTest) => {
      const [sender, receiver] = await User.create(
        ['sender', 'receiver'].map((username) => ({
          username,
          email: `${username}@example.test`,
          displayName: username,
          hashedPassword: 'fixture-hash',
        })),
      );
      const secret = 'friend-directory-test-secret';
      process.env.ACCESS_TOKEN_SECRET = secret;
      const sessionFor = await createFixtureSessionIds([sender._id, receiver._id]);
      const app = express();
      app.use(express.json());
      app.use(protectedRoute);
      app.use('/users', userRoute);
      app.use('/friends', friendRoute);
      app.use(globalErrorHandler);
      const http = app.listen(0, '127.0.0.1');
      caseTest.after(() => new Promise((resolve) => http.close(resolve)));
      await once(http, 'listening');

      const call = async (path: string, account?: FixtureUser, body?: object) => {
        const response = await fetch(`${fixtureOrigin(http)}${path}`, {
          method: body ? 'POST' : 'GET',
          headers: {
            ...(account && {
              Authorization: `Bearer ${jwt.sign({ userId: account._id, sid: sessionFor(account._id) }, secret)}`,
            }),
            ...(body && { 'Content-Type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
        });
        return {
          code: response.status,
          data: response.status === 204 ? null : await fixtureJson<FriendFixtureResponse>(response),
        };
      };

      assert.equal((await call('/users/search?username=receiver')).code, 401);
      assert.equal((await call('/users/search?username=%20', sender)).code, 400);
      const match = await call('/users/search?username=%20RECEIVER%20', sender);
      assert.equal(match.code, 200);
      assert.deepEqual(match.data?.user, {
        _id: String(receiver._id),
        username: 'receiver',
        displayName: 'receiver',
      });
      assert.equal((await call('/users/search?username=receiv', sender)).data?.user, null);
      assert.equal((await call('/users/search?username=sender', sender)).data?.user, null);

      const start = () => call('/friends/requests', sender, { to: String(receiver._id) });
      const firstRequest = await start();
      assert.equal(firstRequest.code, 201);
      assert.equal((await start()).code, 409);
      const received = await call('/friends/requests', receiver);
      assert.equal(received.data?.received[0].from.username, 'sender');
      assert.equal((await call('/friends/requests', sender)).data?.sent[0].to.username, 'receiver');
      assert.equal(
        (
          await call(
            `/friends/requests/${requireValue(firstRequest.data).request._id}/decline`,
            receiver,
            {},
          )
        ).code,
        204,
      );
      assert.equal((await call('/friends/requests', sender)).data?.sent.length, 0);

      const secondRequest = await start();
      assert.equal(secondRequest.code, 201);
      const accepted = await call(
        `/friends/requests/${requireValue(secondRequest.data).request._id}/accept`,
        receiver,
        {},
      );
      assert.equal(accepted.code, 200);
      assert.equal((await call('/friends', sender)).data?.formattedFriends[0].username, 'receiver');
      assert.equal((await call('/friends', receiver)).data?.formattedFriends[0].username, 'sender');
      assert.equal((await call('/friends/requests', receiver)).data?.received.length, 0);

      await blockUserService(receiver._id, String(sender._id));
      assert.equal((await call('/users/search?username=receiver', sender)).data?.user, null);
    },
  );

  await t.test(
    'opening a direct conversation twice returns its canonical ID and public summary',
    async () => {
      const pair = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
      await User.create(
        pair.map((_id, index) => ({
          _id,
          username: `direct-open-${index}`,
          email: `direct-open-${index}@example.test`,
          displayName: `Direct fixture ${index}`,
          hashedPassword: 'fixture-hash',
        })),
      );
      await Friend.create({
        userA: pair[0],
        userB: pair[1],
        requester: pair[0],
        status: 'accepted',
      });
      const open = async () => {
        const result = await invokeHandler<{
          conversation: Awaited<ReturnType<typeof getConversationService>> & {
            directPairKey?: string;
          };
        }>(createConversation, {
          user: { _id: pair[0] },
          body: { type: 'direct', memberIds: [String(pair[1])] },
        });
        assert.equal(result.status, 201);
        return result.body.conversation;
      };
      const [firstOpen, secondOpen] = await Promise.all([open(), open()]);
      assert.ok(firstOpen._id.equals(secondOpen._id));
      assert.equal(firstOpen.isPrimaryDirect, true);
      assert.equal(firstOpen.directPairKey, undefined);
      assert.deepEqual(
        firstOpen.participants.map(({ displayName }) => displayName),
        ['Direct fixture 0', 'Direct fixture 1'],
      );
    },
  );

  await t.test('retrying one send creates one message and one outbox record', async () => {
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Retry fixture', createdBy: first },
      participants: [first, second, third].map((userId) => ({ userId })),
    });
    const clientMessageId = randomUUID();
    const send = async (
      senderId: EntityIdObject,
      content: string,
      id: string = clientMessageId,
    ) => {
      const result = await invokeHandler<{ message: { _id: EntityIdObject } }>(sendGroupMessage, {
        user: { _id: senderId },
        body: { conversationId: String(group._id), clientMessageId: id, content },
      });
      return { code: result.status, message: result.body.message };
    };
    const attempts = await Promise.all([send(first, 'One message'), send(first, 'One message')]);
    assert.deepEqual(attempts.map((item) => item.code).sort(), [200, 201]);
    assert.ok(attempts[0].message._id.equals(attempts[1].message._id));
    assert.equal(await Message.countDocuments({ conversationId: group._id }), 1);
    assert.equal(await MessageOutbox.countDocuments({ conversationId: group._id }), 1);
    assert.equal(
      (await Conversation.findById(group._id).orFail()).unreadCounts?.get(String(third)),
      1,
    );
    assert.equal((await send(first, 'One message', clientMessageId.toUpperCase())).code, 200);
    await assert.rejects(send(first, 'Edited message'), { status: 409 });
    assert.equal((await send(second, 'Another sender')).code, 201);
    assert.equal(await Message.countDocuments({ conversationId: group._id }), 2);
    assert.equal(await MessageOutbox.countDocuments({ conversationId: group._id }), 2);
  });

  await t.test(
    'legacy groups enforce ownership and revoke delivery and history after removal',
    async (caseTest) => {
      const [owner, member, remaining, guest, stranger] = await User.create(
        ['owner', 'member', 'remaining', 'guest', 'stranger'].map((name) => ({
          username: `group-${name}`,
          email: `group-${name}@example.test`,
          displayName: name,
          hashedPassword: 'fixture-hash',
        })),
      );
      await Friend.create({
        userA: owner._id,
        userB: guest._id,
        requester: owner._id,
        status: 'accepted',
      });
      const group = await Conversation.create({
        type: 'group',
        group: { name: 'Old group', createdBy: owner._id },
        participants: [owner, member, remaining].map(({ _id }) => ({ userId: _id })),
        unreadCounts: { [String(member._id)]: 2 },
        seenBy: [member._id],
      });
      const id = String(group._id);
      const events: { rooms: string | string[]; event: string; payload: unknown }[] = [];
      caseTest.mock.method(io, 'to', (rooms: string | string[]) => ({
        emit(event: string, payload: unknown) {
          events.push({ rooms, event, payload });
        },
      }));
      const manage = async (user: FixtureUser, body: object) => {
        const result = await invokeHandler<{ revision: number; left: boolean }>(manageGroup, {
          user,
          params: { conversationId: id },
          body,
        });
        assert.equal(result.status, 200);
        return result.body;
      };
      const send = async (user: FixtureUser) => {
        const result = await invokeHandler<unknown>(sendGroupMessage, {
          user,
          body: { conversationId: id, content: 'Current members only' },
        });
        assert.equal(result.status, 201);
      };

      const legacy = await getConversationService(owner._id, id);
      assert.ok(legacy.group?.ownerId?.equals(owner._id));
      await assert.rejects(manage(member, { action: 'rename', name: 'Not allowed' }), {
        status: 403,
      });
      await assert.rejects(manage(stranger, { action: 'leave' }), { status: 404 });
      await assert.rejects(
        manage(owner, { action: 'add-members', memberIds: [String(stranger._id)] }),
        { status: 403 },
      );
      await assert.rejects(manage(owner, { action: 'leave' }), { status: 409 });
      await assert.rejects(
        manage(owner, { action: 'remove-member', memberId: String(owner._id) }),
        { status: 409 },
      );
      assert.equal(events.length, 0);

      const renamed = await manage(owner, { action: 'rename', name: 'New group' });
      const added = await manage(owner, {
        action: 'add-members',
        memberIds: [String(guest._id), String(guest._id)],
      });
      assert.ok(added.revision > renamed.revision);
      assert.equal((await getConversationService(guest._id, id)).participants.length, 4);
      const removed = await manage(owner, {
        action: 'remove-member',
        memberId: String(member._id),
      });
      assert.ok(removed.revision > added.revision);
      assert.deepEqual(events.at(-1), {
        rooms: `user:${member._id}`,
        event: 'group-access-revoked',
        payload: { conversationId: id, revision: removed.revision },
      });
      const updated = await Conversation.findById(id).orFail();
      assert.equal(updated.unreadCounts?.has(String(member._id)), false);
      assert.equal(
        updated.seenBy.some((id) => id.equals(member._id)),
        false,
      );
      await assert.rejects(getConversationService(member._id, id), { status: 404 });
      await assert.rejects(getMessagesService(id, 10, undefined, member._id), { status: 403 });
      await assert.rejects(send(member), { status: 404 });
      await send(owner);
      const pending = await MessageOutbox.findOne({ conversationId: id }).lean();
      assert.ok(pending);
      assert.ok(!pending.recipients.some((id) => id.equals(member._id)));

      await manage(owner, { action: 'transfer-owner', memberId: String(remaining._id) });
      assert.ok(
        (await getConversationService(remaining._id, id)).group?.ownerId?.equals(remaining._id),
      );
      await assert.rejects(manage(owner, { action: 'rename', name: 'Former owner' }), {
        status: 403,
      });
      assert.equal((await manage(owner, { action: 'leave' })).left, true);
      await manage(guest, { action: 'leave' });
      const page = await getConversationsService(remaining._id, 10);
      assert.ok(page.conversations.some((item) => item._id.equals(group._id)));
      await manage(remaining, { action: 'leave' });
      assert.equal((await Conversation.findById(id).orFail()).participants.length, 0);
      assert.equal(await Message.countDocuments({ conversationId: id }), 1);
    },
  );

  await t.test(
    'message search paginates within the conversation and opens the correct context',
    async () => {
      const [conversation, other] = await Conversation.create(
        ['Search fixture', 'Other conversation'].map((name) => ({
          type: 'group',
          group: { name, createdBy: first },
          participants: [{ userId: first }, { userId: second }],
        })),
      );
      const missingSenderId = new mongoose.Types.ObjectId();
      const messages = await Message.insertMany(
        Array.from({ length: 80 }, (_, index) => ({
          _id: new mongoose.Types.ObjectId(),
          conversationId: conversation._id,
          senderId: index === 18 ? missingSenderId : first,
          content: index >= 10 && index < 35 ? `Road Map ${index}` : `Road release map ${index}`,
        })),
      );
      const unrelated = await Message.create({
        conversationId: other._id,
        senderId: first,
        content: 'Road Map outside the conversation',
      });
      const vietnamese = await Message.create({
        conversationId: conversation._id,
        senderId: second,
        content: 'K\u1ebf ho\u1ea1ch \u0110\u00e0 N\u1eb5ng',
      });

      const params = searchMessagesQuerySchema.parse({ q: '  ROAD MAP  ' });
      const page = await searchMessagesService(conversation._id, first, params);
      assert.equal(page.messages.length, 20);
      assert.deepEqual(page.nextCursor, messages[15]._id);
      assert.equal(page.messages[0].sender.displayName, 'first');
      assert.equal(page.messages[0].senderId, String(first));
      const missingSender = {
        _id: String(missingSenderId),
        displayName: null,
        avatarUrl: null,
      };
      const resultWithoutSender = page.messages.find(({ _id }) => _id.equals(messages[18]._id));
      assert.deepEqual(resultWithoutSender?.sender, missingSender);
      assert.equal(resultWithoutSender?.senderId, String(missingSenderId));
      const lastPage = await searchMessagesService(
        conversation._id,
        first,
        searchMessagesQuerySchema.parse({ ...params, cursor: String(page.nextCursor) }),
      );
      assert.equal(lastPage.nextCursor, null);
      assert.deepEqual(
        [...page.messages, ...lastPage.messages].map((message) => String(message._id)),
        messages
          .slice(10, 35)
          .reverse()
          .map((message) => String(message._id)),
      );
      const localized = await searchMessagesService(conversation._id, first, {
        q: '\u0110\u00e0 N\u1eb5ng'.normalize('NFD'),
      });
      assert.deepEqual(
        localized.messages.map((message) => String(message._id)),
        [String(vietnamese._id)],
      );
      assert.equal(searchMessagesQuerySchema.safeParse({ q: '!?-' }).success, false);
      assert.equal(
        searchMessagesQuerySchema.safeParse({ q: 'road', cursor: 'bad' }).success,
        false,
      );

      const context = await getMessageContextService(conversation._id, messages[15]._id, first);
      assert.deepEqual(context.anchorId, messages[15]._id);
      assert.deepEqual(
        context.messages.map((message) => String(message._id)),
        messages.slice(3, 28).map((message) => String(message._id)),
      );
      const contextWithoutSender = context.messages.find(({ _id }) => _id.equals(messages[18]._id));
      assert.deepEqual(contextWithoutSender?.sender, missingSender);
      const start = await getMessageContextService(conversation._id, messages[0]._id, first);
      assert.deepEqual(start.messages[0]._id, start.anchorId);
      assert.equal(start.messages.length, 13);
      const end = await getMessageContextService(conversation._id, vietnamese._id, first);
      assert.deepEqual(end.messages.at(-1)?._id, end.anchorId);
      assert.equal(end.messages.length, 13);
      await assert.rejects(searchMessagesService(conversation._id, third, params), { status: 403 });
      await assert.rejects(getMessageContextService(conversation._id, messages[15]._id, third), {
        status: 403,
      });
      await assert.rejects(getMessageContextService(conversation._id, unrelated._id, first), {
        status: 404,
      });
    },
  );

  await t.test(
    'private S3 attachment uploads are validated and consumed once',
    async (caseTest) => {
      const secret = 'attachment-test-signing-key';
      const fixtureEnv = {
        ACCESS_TOKEN_SECRET: secret,
        AWS_REGION: 'us-east-1',
        AWS_ACCESS_KEY_ID: 'attachment-test-key-id',
        AWS_SECRET_ACCESS_KEY: 'attachment-test-secret',
        AWS_PROFILE: undefined,
        AWS_SESSION_TOKEN: undefined,
        S3_ATTACHMENTS_BUCKET: 'chime-attachment-test',
      };
      for (const [name, value] of Object.entries(fixtureEnv)) {
        const previous = process.env[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
        caseTest.after(() => {
          if (previous === undefined) delete process.env[name];
          else process.env[name] = previous;
        });
      }

      const conversation = await Conversation.create({
        type: 'group',
        group: { name: 'Attachment fixture', createdBy: first },
        participants: [{ userId: first }, { userId: second }],
      });
      const sessionFor = await createFixtureSessionIds([first, second, third]);
      const app = express();
      app.use(express.json(), protectedRoute);
      app.use('/conversations', conversationRoute);
      app.use('/messages', messageRoute);
      app.use(globalErrorHandler);
      const http = app.listen(0, '127.0.0.1');
      caseTest.after(() => new Promise((resolve) => http.close(resolve)));
      await once(http, 'listening');

      const call = async (
        path: string,
        userId: EntityIdObject,
        body?: object,
        method = body ? 'POST' : 'GET',
      ) => {
        const response = await fetch(`${fixtureOrigin(http)}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${jwt.sign({ userId, sid: sessionFor(userId) }, secret)}`,
            ...(body && { 'Content-Type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
        });
        return {
          status: response.status,
          cache: response.headers.get('cache-control'),
          data: await fixtureJson<AttachmentFixtureResponse>(response),
        };
      };

      const base = `/conversations/${conversation._id}`;
      const clientMessageId = randomUUID();
      const checksum = createHash('sha256').update('hello').digest('base64');
      const file = { clientMessageId, checksum, size: 5, name: 'Notes.txt' };
      assert.equal((await call(`${base}/attachments`, third, file)).status, 403);
      assert.equal(
        (await call(`${base}/attachments`, first, { ...file, size: 11 * 1024 ** 2 })).status,
        400,
      );
      assert.equal(
        (await call(`${base}/attachments`, first, { ...file, name: 'image.svg' })).status,
        400,
      );
      const signed = await call(`${base}/attachments`, first, file);
      assert.equal(signed.status, 201);
      assert.equal(signed.cache, 'no-store');
      const { attachmentId, fields } = signed.data;
      const policy = JSON.parse(Buffer.from(fields.Policy, 'base64').toString('utf8')) as {
        conditions: (Record<string, unknown> | unknown[])[];
      };
      assert.ok(
        policy.conditions.some(
          (condition) =>
            !Array.isArray(condition) && condition['x-amz-checksum-sha256'] === checksum,
        ),
      );
      assert.ok(
        policy.conditions.some(
          (condition) => JSON.stringify(condition) === '["content-length-range",5,5]',
        ),
      );
      assert.equal(fields.key, `attachments/${attachmentId}`);
      const metadata = { ContentLength: 5, ContentType: 'text/plain', ChecksumSHA256: 'wrong' };
      const head = caseTest.mock.method(S3Client.prototype, 'send', async (command: unknown) => {
        assert.ok(command instanceof HeadObjectCommand);
        assert.equal(command.input.Key, fields.key);
        assert.equal(command.input.ChecksumMode, 'ENABLED');
        return metadata;
      });
      const body = { conversationId: String(conversation._id), clientMessageId, attachmentId };
      assert.equal((await call('/messages/group', second, body)).status, 410);
      assert.equal((await call('/messages/group', first, body)).status, 409);
      assert.equal(await Message.countDocuments({ conversationId: conversation._id }), 0);
      metadata.ChecksumSHA256 = checksum;
      const attempts = await Promise.all([
        call('/messages/group', first, body),
        call('/messages/group', first, body),
      ]);
      assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
      const sent = requireValue(attempts.find(({ status }) => status === 201));
      const verificationCount = head.mock.callCount();
      const replayed = await call('/messages/group', first, body);
      assert.equal(replayed.status, 200);
      assert.equal(replayed.data.message._id, sent.data.message._id);
      assert.equal(head.mock.callCount(), verificationCount);
      assert.equal(await AttachmentUpload.countDocuments({ _id: attachmentId }), 0);
      assert.equal(await Message.countDocuments({ conversationId: conversation._id }), 1);
      assert.equal(
        (await Conversation.findById(conversation._id).orFail()).lastMessage?.content,
        'Notes.txt',
      );
      assert.deepEqual(sent.data.message.attachment, {
        _id: attachmentId,
        name: file.name,
        contentType: 'text/plain',
        size: 5,
      });

      const attachment = `${base}/messages/${sent.data.message._id}/attachment`;
      const download = await call(`${attachment}?disposition=preview`, second);
      assert.equal(download.status, 200);
      assert.equal(download.cache, 'no-store');
      const url = new URL(download.data.url);
      assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
      assert.match(
        requireValue(url.searchParams.get('response-content-disposition')),
        /^attachment;/,
      );
      await Conversation.updateOne(
        { _id: conversation._id },
        { $pull: { participants: { userId: second } } },
      );
      assert.equal((await call(attachment, second)).status, 403);

      const messagePath = `${base}/messages/${sent.data.message._id}`;
      const deleted = await call(messagePath, first, { revision: 0 }, 'DELETE');
      assert.equal(deleted.status, 200);
      assert.equal(deleted.data.message.attachment, undefined);
      assert.equal(deleted.data.message.deletedAttachmentId, undefined);
      assert.equal(deleted.data.message.sendFingerprint, undefined);
      assert.equal((await call(attachment, first)).status, 404);
      assert.equal(
        (await Conversation.findById(conversation._id).orFail()).lastMessage?.content,
        'Message deleted',
      );
      const stored = await Message.findById(sent.data.message._id)
        .select('_id deletedAttachmentId')
        .lean()
        .orFail();
      assert.equal(String(stored.deletedAttachmentId), attachmentId);
      assert.equal((await call('/messages/group', first, body)).status, 200);
      const rejected = await call('/messages/group', first, {
        conversationId: String(conversation._id),
        content: 'Reply to deleted original',
        replyToId: sent.data.message._id,
      });
      assert.equal(rejected.status, 404);
    },
  );

  await t.test(
    'outbox rollback preserves queued events and history follows sequence across ObjectIds',
    async () => {
      const group = await Conversation.create({
        type: 'group',
        group: { name: 'Outbox fixture', createdBy: first },
        participants: [{ userId: first }, { userId: second }],
      });
      const [legacy, earlier, later] = await Message.create(
        [
          { _id: new mongoose.Types.ObjectId('ffffffffffffffffffffffff'), content: 'legacy' },
          {
            _id: new mongoose.Types.ObjectId('f00000000000000000000001'),
            sequence: 1,
            content: 'ordered marker first',
          },
          {
            _id: new mongoose.Types.ObjectId('100000000000000000000001'),
            sequence: 2,
            content: 'ordered marker second',
          },
        ].map((message) => ({ ...message, conversationId: group._id, senderId: first })),
      );
      await MessageOutbox.create({
        _id: later._id,
        conversationId: group._id,
        recipients: [first, second],
      });

      const bus = mongoDatabase().collection('test_outbox_socket_events');
      await bus.createIndex({ createdAt: 1 });
      await assert.rejects(
        dispatchMessageBatch({
          async insertMany(documents, options) {
            await bus.insertMany(documents, options);
            throw new Error('worker crashed before commit');
          },
        }),
        /worker crashed/,
      );
      assert.equal(await bus.countDocuments(), 0);
      assert.ok(await MessageOutbox.exists({ _id: later._id }));
      await Conversation.updateOne(
        { _id: group._id },
        { $pull: { participants: { userId: second } } },
      );
      await Promise.all([dispatchMessageBatch(bus), dispatchMessageBatch(bus)]);
      const published = await bus
        .find({ 'data.packet.data.message._id': String(later._id) })
        .toArray();
      assert.equal(published.length, 1);
      assert.deepEqual(published[0].data.opts.rooms, [`user:${first}`]);
      assert.equal(await MessageOutbox.exists({ _id: later._id }), null);

      const head = await getMessagesService(group._id, 1, undefined, first);
      assert.deepEqual(
        head.messages.map(({ _id }) => _id),
        [later._id],
      );
      const tail = await getMessagesService(group._id, 3, head.nextCursor ?? undefined, first);
      assert.deepEqual(
        tail.messages.map(({ _id }) => _id),
        [legacy._id, earlier._id],
      );
      const context = await getMessageContextService(group._id, earlier._id, first);
      assert.deepEqual(
        context.messages.map(({ _id }) => _id),
        [legacy._id, earlier._id, later._id],
      );
      const search = await searchMessagesService(group._id, first, { q: 'ordered marker' });
      assert.deepEqual(
        search.messages.map(({ _id }) => _id),
        [later._id, earlier._id],
      );
      const olderMatch = await searchMessagesService(group._id, first, {
        q: 'ordered marker',
        cursor: later._id,
      });
      assert.deepEqual(
        olderMatch.messages.map(({ _id }) => _id),
        [earlier._id],
      );
    },
  );

  await t.test(
    'group channels isolate private history, unread counts, and realtime recipients',
    async (caseTest) => {
      const secret = 'channel-fixture-key';
      process.env.ACCESS_TOKEN_SECRET = secret;
      const sessionFor = await createFixtureSessionIds([first, second, third]);
      const group = await Conversation.create({
        type: 'group',
        group: { name: 'Channel fixture', createdBy: first, ownerId: first },
        participants: [first, second, third].map((userId) => ({ userId })),
      });
      const recorded: { rooms: string | string[]; event: string; payload: unknown }[] = [];
      caseTest.mock.method(io, 'to', (rooms: string | string[]) => ({
        emit(event: string, payload: unknown) {
          recorded.push({ rooms, event, payload });
        },
      }));
      const app = express();
      app.use(express.json(), protectedRoute);
      app.use('/conversations', conversationRoute);
      app.use('/messages', messageRoute);
      app.use(globalErrorHandler);
      const http = app.listen(0, '127.0.0.1');
      caseTest.after(() => new Promise((resolve) => http.close(resolve)));
      await once(http, 'listening');
      const call = (id: Types.ObjectId, path: string, method = 'GET', body?: object) =>
        fetch(fixtureOrigin(http) + path, {
          method,
          headers: {
            Authorization: `Bearer ${jwt.sign({ userId: id, sid: sessionFor(id) }, secret)}`,
            'Content-Type': 'application/json',
          },
          body: body && JSON.stringify(body),
        });
      const groupPath = `/conversations/${group._id}`;
      const channelsPath = `${groupPath}/channels`;
      const directory = async (id: Types.ObjectId) =>
        fixtureJson<{ canManage: boolean; channels: ChannelSummary[] }>(
          await call(id, channelsPath),
        );
      const send = (sender: Types.ObjectId, conversationId: string, content: string) =>
        call(sender, '/messages/group', 'POST', {
          conversationId,
          content,
          clientMessageId: randomUUID(),
        });

      assert.equal(
        (await call(second, channelsPath, 'POST', { name: 'Ideas', visibility: 'group' })).status,
        403,
      );
      const competing = await Promise.all(
        ['Ideas', 'ideas'].map((name) =>
          call(first, channelsPath, 'POST', { name, visibility: 'group' }),
        ),
      );
      assert.deepEqual(competing.map(({ status }) => status).sort(), [201, 409]);
      const publicChannel = (
        await fixtureJson<{ channel: ChannelSummary }>(
          requireValue(competing.find(({ status }) => status === 201)),
        )
      ).channel;
      const privateChannelResponse = await call(first, channelsPath, 'POST', {
        name: 'Planning',
        visibility: 'private',
        memberIds: [String(second)],
      });
      assert.equal(privateChannelResponse.status, 201);
      const { channel: privateChannel } = await fixtureJson<{ channel: ChannelSummary }>(
        privateChannelResponse,
      );
      assert.equal((await directory(first)).canManage, true);
      assert.deepEqual(
        (await directory(third)).channels.map(({ id }) => id),
        [publicChannel.id],
      );
      assert.equal(
        (await directory(second)).channels.find(({ id }) => id === privateChannel.id)?.memberIds,
        undefined,
      );
      assert.equal((await call(third, `/conversations/${privateChannel.id}`)).status, 404);
      assert.equal((await call(third, `/conversations/${privateChannel.id}/messages`)).status, 403);
      assert.equal((await send(third, privateChannel.id, 'Denied')).status, 404);
      assert.equal(
        (
          await call(first, `/conversations/${privateChannel.id}/group`, 'PATCH', {
            action: 'rename',
            name: 'Wrong API',
          })
        ).status,
        404,
      );
      assert.equal(
        (await getConversationsService(first, 100)).conversations.some(
          ({ _id }) => String(_id) === privateChannel.id,
        ),
        false,
      );

      const response = await send(first, privateChannel.id, 'Private planning note');
      assert.equal(response.status, 201);
      const { message } = await fixtureJson<{ message: { _id: string } }>(response);
      assert.equal(
        (await directory(second)).channels.find(({ id }) => id === privateChannel.id)?.unreadCount,
        1,
      );
      assert.equal(
        (await directory(second)).channels.find(({ id }) => id === publicChannel.id)?.unreadCount,
        0,
      );
      assert.equal(
        (await Conversation.findById(group._id).orFail()).unreadCounts?.get(String(second)),
        undefined,
      );

      const bus = mongoDatabase().collection('channel_test_socket_events');
      await dispatchMessageBatch(bus);
      const published = requireValue(
        await bus.findOne({ 'data.packet.data.message._id': message._id }),
      );
      assert.deepEqual(
        new Set(published.data.opts.rooms),
        new Set([`user:${first}`, `user:${second}`]),
      );
      assert.equal(
        (
          await call(second, `/conversations/${privateChannel.id}/seen`, 'PATCH', {
            lastMessageId: message._id,
          })
        ).status,
        200,
      );
      assert.equal(
        (await directory(second)).channels.find(({ id }) => id === privateChannel.id)?.unreadCount,
        0,
      );

      assert.equal(
        (
          await call(first, `${channelsPath}/${privateChannel.id}`, 'PATCH', {
            action: 'set-members',
            memberIds: [String(new mongoose.Types.ObjectId())],
          })
        ).status,
        400,
      );
      const change = await call(first, `${channelsPath}/${privateChannel.id}`, 'PATCH', {
        action: 'set-members',
        memberIds: [String(third)],
      });
      assert.equal(change.status, 200);
      assert.ok(
        recorded.some(
          ({ rooms, event }) =>
            event === 'group-access-revoked' && JSON.stringify(rooms).includes(String(second)),
        ),
      );
      assert.equal(
        (await call(second, `/conversations/${privateChannel.id}/messages`)).status,
        403,
      );
      assert.equal((await call(third, `/conversations/${privateChannel.id}/messages`)).status, 200);
      const queued = await send(
        first,
        privateChannel.id,
        'Message awaiting delivery during removal',
      );
      assert.equal(queued.status, 201);
      const queuedId = (await fixtureJson<{ message: { _id: string } }>(queued)).message._id;
      assert.equal(
        (
          await call(first, `${groupPath}/group`, 'PATCH', {
            action: 'remove-member',
            memberId: String(third),
          })
        ).status,
        200,
      );
      assert.equal((await call(third, channelsPath)).status, 404);
      assert.equal(
        (await send(third, privateChannel.id, 'Removed from the whole group')).status,
        404,
      );
      assert.equal(
        (await send(third, publicChannel.id, 'Removed from public channels too')).status,
        404,
      );
      await dispatchMessageBatch(bus);
      const afterRemoval = requireValue(
        await bus.findOne({ 'data.packet.data.message._id': queuedId }),
      );
      assert.deepEqual(afterRemoval.data.opts.rooms, [`user:${first}`]);
      assert.equal(await Message.countDocuments({ conversationId: privateChannel.id }), 2);

      const transfer = await call(first, `${groupPath}/group`, 'PATCH', {
        action: 'transfer-owner',
        memberId: String(second),
      });
      assert.equal(transfer.status, 200);
      assert.equal((await directory(second)).canManage, true);
      assert.equal(
        (await call(second, `/conversations/${privateChannel.id}/messages`)).status,
        200,
      );
      assert.equal(
        (await call(first, channelsPath, 'POST', { name: 'Former owner', visibility: 'group' }))
          .status,
        403,
      );
    },
  );

  await t.test(
    'group search paginates across accessible channels and rechecks access before returning snippets',
    async (caseTest) => {
      const secret = 'group-search-fixture';
      process.env.ACCESS_TOKEN_SECRET = secret;
      const sessionFor = await createFixtureSessionIds([first, second, third]);
      const participant = (userId: Types.ObjectId) => ({ userId });
      const group = await Conversation.create({
        type: 'group',
        group: { name: 'Search group', ownerId: first },
        participants: [first, second].map(participant),
      });
      const createChild = (name: string, visibility: 'group' | 'private') =>
        Conversation.create({
          type: 'group',
          group: { name, ownerId: first },
          channel: { groupId: group._id, nameKey: name.toLowerCase(), visibility },
          participants: [first, second].map(participant),
        });
      const [publicChannel, privateChannel, otherGroup] = await Promise.all([
        createChild('Shipping', 'group'),
        createChild('Budget', 'private'),
        Conversation.create({
          type: 'group',
          group: { name: 'Separate group', ownerId: first },
          participants: [first, second].map(participant),
        }),
      ]);
      const createdAt = new Date('2026-02-05T12:00:00.000Z');
      const phrase = 'launch checklist';
      const visible = await Message.insertMany(
        Array.from({ length: 22 }, (_, index) => ({
          conversationId: index % 2 ? publicChannel._id : group._id,
          senderId: index % 2 ? second : first,
          content: phrase + ' step ' + index,
          createdAt,
          ...(index === 1 && {
            attachment: {
              _id: new mongoose.Types.ObjectId(),
              name: 'Checklist.pdf',
              contentType: 'application/pdf',
              size: 100,
            },
          }),
        })),
      );
      const [privateMessage] = await Message.create([
        {
          conversationId: privateChannel._id,
          senderId: first,
          createdAt,
          content: phrase + ' confidential',
        },
        {
          conversationId: group._id,
          senderId: first,
          createdAt,
          content: phrase + ' removed',
          deletedAt: createdAt,
        },
        {
          conversationId: otherGroup._id,
          senderId: second,
          createdAt,
          content: phrase + ' external',
        },
      ]);

      const app = express();
      app.use(express.json(), protectedRoute);
      app.use('/conversations', conversationRoute);
      app.use(globalErrorHandler);
      const server = app.listen(0, '127.0.0.1');
      caseTest.after(() => new Promise((resolve) => server.close(resolve)));
      await once(server, 'listening');
      const groupPath = `/conversations/${group._id}`;
      const call = (id: Types.ObjectId, path: string, method = 'GET', body?: object) =>
        fetch(fixtureOrigin(server) + path, {
          method,
          headers: {
            Authorization: `Bearer ${jwt.sign({ userId: id, sid: sessionFor(id) }, secret)}`,
            'Content-Type': 'application/json',
          },
          body: body && JSON.stringify(body),
        });
      const search = (id: Types.ObjectId, filters: Record<string, string> = {}) =>
        call(id, `${groupPath}/channels/search?${new URLSearchParams({ q: phrase, ...filters })}`);
      const firstPage = await search(second);
      assert.equal(firstPage.status, 200);
      assert.equal(firstPage.headers.get('cache-control'), 'no-store');
      const page = await fixtureJson<GroupMessageSearchPage>(firstPage);
      assert.equal(page.items.length, 20);
      const tail = await fixtureJson<GroupMessageSearchPage>(
        await search(second, { cursor: requireValue(page.nextCursor) }),
      );
      assert.equal(tail.nextCursor, null);
      assert.deepEqual(
        [...page.items, ...tail.items].map(({ id }) => id),
        [String(privateMessage._id), ...visible.map(({ _id }) => String(_id)).reverse()],
      );
      assert.deepEqual(
        new Set(page.conversationIds),
        new Set([group.id, publicChannel.id, privateChannel.id]),
      );
      assert.equal(page.items.find(({ id }) => id === privateMessage.id)?.channelName, 'Budget');
      assert.equal((await search(third)).status, 404);
      assert.equal((await search(second, { cursor: 'invalid' })).status, 400);
      const filtered = await fixtureJson<GroupMessageSearchPage>(
        await search(second, {
          senderId: String(second),
          hasAttachment: 'true',
          from: createdAt.toISOString(),
          until: new Date(createdAt.getTime() + 1).toISOString(),
        }),
      );
      assert.deepEqual(
        filtered.items.map(({ id }) => id),
        [String(visible[1]._id)],
      );
      const older = await fixtureJson<GroupMessageSearchPage>(
        await search(second, { until: createdAt.toISOString() }),
      );
      assert.deepEqual(older.items, []);

      const queried = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const originalFind = Message.find.bind(Message);
      const find = caseTest.mock.method(Message, 'find', (filter: FilterQuery<MessageRecord>) => {
        const query = originalFind(filter);
        if (filter.$text && filter.conversationId === privateChannel.id) {
          const execute = query.exec.bind(query);
          query.exec = async () => {
            const rows = await execute();
            queried.resolve();
            await resume.promise;
            return rows;
          };
        }
        return query;
      });
      const inFlight = search(second);
      try {
        assert.equal(
          await Promise.race([queried.promise.then(() => true), inFlight.then(() => false)]),
          true,
        );
        const revoked = await call(first, `${groupPath}/channels/${privateChannel.id}`, 'PATCH', {
          action: 'set-members',
          memberIds: [],
        });
        assert.equal(revoked.status, 200);
      } finally {
        resume.resolve();
        find.mock.restore();
      }
      const remaining = await fixtureJson<GroupMessageSearchPage>(await inFlight);
      assert.equal(remaining.items.length, 20);
      assert.ok(!remaining.conversationIds.includes(privateChannel.id));
      assert.ok(!JSON.stringify(remaining).includes('confidential'));
      assert.equal(
        (
          await call(
            second,
            `/conversations/${privateChannel.id}/messages/${privateMessage.id}/context`,
          )
        ).status,
        403,
      );
    },
  );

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
    assert.equal(session?.refreshToken, hashRefreshToken(rawToken));
    assert.match(await refreshTokenService(rawToken), /^[^.]+\.[^.]+\.[^.]+$/);
    await signOutService(rawToken);
    assert.equal(await Session.collection.findOne({ _id: insertedId }), null);
  });
});
