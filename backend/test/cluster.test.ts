import {
  createFixtureSession,
  createFixtureSessionIds,
  fixtureJson,
  requireValue,
} from './fixtures.js';
import type { FixtureUser } from './fixtures.js';
import type { Socket as ClientSocket } from 'socket.io-client';
import type { ServerEvents, VoiceAction } from '#app/types/realtime';
import type { CallSignal } from '#app/modules/voice/dto/voice-signaling.dto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { io } from 'socket.io-client';
import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import ScheduledMessage from '#app/modules/scheduled-messages/scheduled-message.model';
import User from '#app/modules/users/user.model';
import Session from '#app/modules/auth/session.model';
import VoiceCall from '#app/modules/voice/voice-call.model';

type FixtureBackend = { address: string; stop: () => Promise<void> };
type FixtureMessage = {
  _id: string;
  content: string;
  sequence: number;
  revision?: number;
  deletedAt?: string;
  sendFingerprint?: string;
  replyTo?: { _id: string; preview: string; revision?: number };
};
type FixtureHistory = {
  calls: { id: string; outcome: string; unread: boolean; direction: string }[];
  nextCursor: string | null;
};

const port = process.env.CHIME_TEST_MONGO_PORT;
const entry = fileURLToPath(new URL('../src/server.js', import.meta.url));

const waitFor = async (condition: () => unknown, description: string) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(30);
  }
  assert.fail(`Timed out waiting for ${description}`);
};

const startBackend = async (
  cwd: string,
  databaseUrl: string,
  secret: string,
  children: (() => Promise<void>)[],
) => {
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      PORT: '0',
      TRUST_PROXY_HOPS: '0',
      MONGODB_CONNECTION_STRING: databaseUrl,
      ACCESS_TOKEN_SECRET: secret,
      S3_ATTACHMENTS_BUCKET: '',
    },
  });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  };
  children.push(stop);
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  let address: string | undefined;
  await waitFor(() => {
    if (child.exitCode !== null) assert.fail(output);
    const match = output.match(/Server is running on port (\d+)/);
    if (match) address = `http://127.0.0.1:${match[1]}`;
    return address;
  }, 'backend readiness');
  return { address: requireValue(address), stop };
};

test(
  'two Socket.IO instances deliver committed messages and recover after an instance stops',
  {
    skip: !port,
    timeout: 45_000,
  },
  async (t) => {
    assert.ok(port);
    assert.match(port, /^\d+$/);
    const database = `chime_cluster_${randomUUID().replaceAll('-', '')}`;
    const databaseUrl = `mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`;
    const secret = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), 'chime-cluster-'));
    const children: (() => Promise<void>)[] = [];
    const sockets: ClientSocket[] = [];
    t.after(async () => {
      for (const socket of sockets) socket.disconnect();
      await Promise.all(children.map((stop) => stop()));
      try {
        if (mongoose.connection.db?.databaseName === database)
          await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
        await rmdir(cwd);
      }
    });
    await mongoose.connect(databaseUrl);
    const [sender, receiver, outsider] = await User.create(
      ['sender', 'receiver', 'outsider'].map((name) => ({
        username: name,
        email: `${name}@example.test`,
        displayName: name,
        hashedPassword: 'fixture',
      })),
    );
    const conversation = await Conversation.create({
      type: 'group',
      group: { name: 'Cluster fixture', createdBy: sender._id },
      participants: [{ userId: sender._id }, { userId: receiver._id }],
    });
    const left = await startBackend(cwd, databaseUrl, secret, children);
    const right = await startBackend(cwd, databaseUrl, secret, children);
    const sessionFor = await createFixtureSessionIds([sender._id, receiver._id, outsider._id]);
    const tokenFor = (user: FixtureUser, sid = sessionFor(user._id)) =>
      jwt.sign({ userId: user._id, sid }, secret);
    const connect = async (
      backend: FixtureBackend,
      user: FixtureUser,
      messages: FixtureMessage[],
      sid?: string,
    ) => {
      const socket = io(backend.address, {
        auth: { token: tokenFor(user, sid) },
        transports: ['websocket'],
        autoConnect: false,
        reconnection: false,
      });
      sockets.push(socket);
      socket.on('new-message', ({ message }: { message: FixtureMessage }) =>
        messages.push(message),
      );
      let ready = false;
      socket.once('chat-ready', () => {
        ready = true;
      });
      socket.connect();
      await waitFor(() => ready, 'the user room to be ready');
      return socket;
    };
    const seen: FixtureMessage[] = [];
    const foreign: FixtureMessage[] = [];
    let live = await connect(right, receiver, seen);
    const foreignSocket = await connect(right, outsider, foreign);

    await t.test('device receipts synchronize accounts across Socket.IO instances', async () => {
      const group = await Conversation.create({
        type: 'group',
        group: { name: 'Receipt cluster', ownerId: sender._id },
        participants: [{ userId: sender._id }, { userId: receiver._id }],
      });
      const message = await Message.create({
        conversationId: group._id,
        senderId: sender._id,
        content: 'Device receipt',
        sequence: 1,
      });
      await Conversation.updateOne(
        { _id: group._id },
        {
          $set: {
            messageSequence: 1,
            lastMessage: { _id: message.id, content: message.content, senderId: sender._id },
          },
        },
      );
      const ownerSocket = await connect(left, sender, []);
      const otherDevice = await createFixtureSession(receiver._id);
      const receiverTab = await connect(left, receiver, [], String(otherDevice._id));
      const changes: {
        receipts: { messageId: string; readBy: string[]; deliveredTo: string[] }[];
      }[] = [];
      ownerSocket.on('message-receipts', (event) => changes.push(event));
      const receiptsPath = `/api/conversations/${group.id}/receipts`;
      const ack = (backend: FixtureBackend, body: object, sid?: string) =>
        fetch(backend.address + receiptsPath, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenFor(receiver, sid)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
      assert.equal((await ack(right, { deliveredIds: [message.id] })).status, 200);
      await waitFor(
        () =>
          changes.some(({ receipts }) =>
            receipts.some(
              (item) =>
                item.messageId === message.id &&
                item.deliveredTo.includes(String(receiver._id)) &&
                item.readBy.length === 0,
            ),
          ),
        'cross-instance delivered receipt',
      );
      assert.equal(
        (await ack(right, { readIds: [message.id] }, String(otherDevice._id))).status,
        200,
      );
      await waitFor(
        () =>
          changes.some(({ receipts }) =>
            receipts.some(
              (item) => item.messageId === message.id && item.readBy.includes(String(receiver._id)),
            ),
          ),
        'cross-instance read receipt',
      );
      const history = await fetch(`${left.address}/api/conversations/${group.id}/messages`, {
        headers: { Authorization: `Bearer ${tokenFor(sender)}` },
      });
      const restored = await fixtureJson<{ messages: { receipts: { readBy: string[] } }[] }>(
        history,
      );
      assert.deepEqual(restored.messages[0].receipts.readBy, [String(receiver._id)]);
      ownerSocket.disconnect();
      receiverTab.disconnect();
      await Session.deleteOne({ _id: otherDevice._id });
    });

    await t.test(
      'revoking one device closes its sockets on both nodes and invalidates its tokens',
      async () => {
        const refreshToken = randomBytes(64).toString('hex');
        const revoked = await createFixtureSession(receiver._id, refreshToken);
        const revokedId = String(revoked._id);
        const sessions = `${left.address}/api/auth/sessions`;
        const headers = (user: FixtureUser, sid?: string) => ({
          Authorization: `Bearer ${tokenFor(user, sid)}`,
        });
        const target = `${sessions}/${revokedId}`;
        const remoteTab = await connect(right, receiver, [], revokedId);
        const localTab = await connect(left, receiver, [], revokedId);
        const page = await fetch(sessions, { headers: headers(receiver) });
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('cache-control'), 'no-store');
        const { items } = await fixtureJson<{ items: { id: string; current: boolean }[] }>(page);
        assert.deepEqual(
          items.map(({ id, current }) => ({ id, current })),
          [
            { id: revokedId, current: false },
            { id: sessionFor(receiver._id), current: true },
          ],
        );
        assert.ok(!JSON.stringify(items).includes('refreshToken'));
        assert.equal(
          (await fetch(target, { method: 'DELETE', headers: headers(outsider) })).status,
          204,
        );
        assert.ok(await Session.exists({ _id: revokedId }));
        assert.equal(
          (
            await fetch(`${sessions}/${sessionFor(receiver._id)}`, {
              method: 'DELETE',
              headers: headers(receiver),
            })
          ).status,
          409,
        );

        assert.equal(
          (await fetch(target, { method: 'DELETE', headers: headers(receiver) })).status,
          204,
        );
        await waitFor(
          () => !remoteTab.connected && !localTab.connected,
          'both revoked tabs to disconnect',
        );
        assert.ok(live.connected && foreignSocket.connected);
        const reconnectRejected = new Promise<Error>((resolve) =>
          remoteTab.once('connect_error', resolve),
        );
        remoteTab.connect();
        assert.equal((await reconnectRejected).message, 'Authentication required');
        assert.equal(
          (await fetch(`${right.address}/api/users/me`, { headers: headers(receiver, revokedId) }))
            .status,
          403,
        );
        assert.equal(
          (
            await fetch(`${right.address}/api/auth/refresh`, {
              method: 'POST',
              headers: { Cookie: `refreshToken=${refreshToken}` },
            })
          ).status,
          403,
        );
        assert.equal(
          (await fetch(`${right.address}/api/users/me`, { headers: headers(receiver) })).status,
          200,
        );
        assert.equal(
          (await fetch(target, { method: 'DELETE', headers: headers(receiver) })).status,
          204,
        );
      },
    );

    await t.test(
      'voice calls reserve both accounts and relay only to the selected tabs',
      async () => {
        const alice = await connect(left, sender, []);
        const aliceTab = await connect(right, sender, []);
        const receiverTab = await connect(left, receiver, []);
        const direct = await Conversation.create({
          type: 'direct',
          participants: [{ userId: sender._id }, { userId: receiver._id }],
        });
        const sendVoice = (
          socket: ClientSocket,
          event: VoiceAction,
          payload: { callId: string; conversationId?: string; signal?: CallSignal },
        ): Promise<{ ok: boolean }> => socket.timeout(8000).emitWithAck(`voice:${event}`, payload);
        const voiceEvent = <E extends 'incoming' | 'accepted' | 'signal' | 'ended' | 'history'>(
          socket: ClientSocket,
          event: E,
        ) =>
          new Promise<Parameters<ServerEvents[`voice:${E}`]>[0]>((resolve, reject) => {
            const name: string = `voice:${event}`;
            const receive = (payload: Parameters<ServerEvents[`voice:${E}`]>[0]) => {
              clearTimeout(timer);
              resolve(payload);
            };
            const timer = setTimeout(() => {
              socket.off(name, receive);
              reject(new Error(`Timed out waiting for ${name}`));
            }, 7000);
            socket.once(name, receive);
          });
        const start = (
          socket: ClientSocket,
          conversationId: string,
          callId: string = randomUUID(),
        ) => sendVoice(socket, 'start', { conversationId, callId });

        assert.equal((await start(alice, direct.id)).ok, false, 'requires friendship');
        assert.equal((await start(foreignSocket, direct.id)).ok, false, 'requires membership');
        const extraTab = await connect(left, sender, []);
        assert.equal((await start(extraTab, conversation.id)).ok, false, 'rejects group calls');
        await Friend.create({
          userA: sender._id,
          userB: receiver._id,
          requester: sender._id,
          status: 'accepted',
        });

        const ring = voiceEvent(live, 'incoming');
        const otherRing = voiceEvent(receiverTab, 'incoming');
        const callIds = [randomUUID(), randomUUID()];
        const senders = [aliceTab, await connect(left, sender, [])];
        const results = await Promise.all(
          senders.map((socket, index) => start(socket, direct.id, callIds[index])),
        );
        assert.equal(results.filter(({ ok }) => ok).length, 1);
        const index = results.findIndex(({ ok }) => ok);
        const caller = senders[index];
        const callId = callIds[index];
        assert.equal((await ring).callId, callId);
        assert.equal((await otherRing).callId, callId);
        assert.equal((await sendVoice(foreignSocket, 'accept', { callId })).ok, false);
        const signal: CallSignal = {
          kind: 'description',
          description: { type: 'offer', sdp: 'v=0' },
        };
        assert.equal((await sendVoice(caller, 'signal', { callId, signal })).ok, false);

        const accepted = voiceEvent(caller, 'accepted');
        const recipients = [live, receiverTab];
        const received = await Promise.all(
          recipients.map((socket) => sendVoice(socket, 'accept', { callId })),
        );
        assert.equal(received.filter(({ ok }) => ok).length, 1);
        assert.equal((await accepted).callId, callId);
        const receiverIndex = received.findIndex(({ ok }) => ok);
        const callee = recipients[receiverIndex];
        const otherTab = recipients[1 - receiverIndex];
        const leaked: unknown[] = [];
        otherTab.on('voice:signal', (data) => leaked.push(data));
        foreignSocket.on('voice:signal', (data) => leaked.push(data));
        assert.equal((await sendVoice(otherTab, 'signal', { callId, signal })).ok, false);
        assert.equal(
          (await sendVoice(callee, 'signal', { callId, signal })).ok,
          false,
          'only caller may offer',
        );
        const relayed = voiceEvent(callee, 'signal');
        assert.equal((await sendVoice(caller, 'signal', { callId, signal })).ok, true);
        assert.deepEqual(await relayed, { callId, signal });
        assert.equal((await sendVoice(callee, 'heartbeat', { callId })).ok, true);
        assert.equal((await sendVoice(callee, 'connected', { callId })).ok, true);
        assert.deepEqual(leaked, []);

        const ended = voiceEvent(callee, 'ended');
        caller.disconnect();
        assert.deepEqual(await ended, { callId, reason: 'disconnected' });
        const completed = await VoiceCall.findOne({ callId }).lean().orFail();
        assert.equal(completed.outcome, 'completed');
        assert.equal(completed.active, false);
        assert.ok(completed.connectedAt);
        assert.equal(completed.callerSocket, undefined);

        const missedId = randomUUID();
        const unanswered = await connect(left, sender, []);
        const missed = voiceEvent(live, 'history');
        assert.equal((await start(unanswered, direct.id, missedId)).ok, true);
        await VoiceCall.updateOne({ callId: missedId }, { $set: { nextDeadline: new Date(0) } });
        assert.equal((await missed).outcome, 'missed');
        assert.equal((await sendVoice(live, 'accept', { callId: missedId })).ok, false);
        assert.equal(await VoiceCall.countDocuments({ callId: missedId }), 1);

        live.disconnect();
        receiverTab.disconnect();
        const offlineCaller = await connect(right, sender, []);
        const offlineId = randomUUID();
        assert.deepEqual(await start(offlineCaller, direct.id, offlineId), {
          ok: true,
          offline: true,
        });
        assert.equal(
          (await VoiceCall.findOne({ callId: offlineId }).lean().orFail()).endReason,
          'offline',
        );
        live = await connect(right, receiver, seen);

        const historyPath = `${right.address}/api/conversations/${direct.id}/calls`;
        const history = (user: FixtureUser, suffix = '', method = 'GET', body?: object) =>
          fetch(`${historyPath}${suffix}`, {
            method,
            headers: {
              Authorization: `Bearer ${tokenFor(user)}`,
              'Content-Type': 'application/json',
            },
            body: body && JSON.stringify(body),
          });
        assert.equal((await history(outsider)).status, 404);
        const response = await history(receiver);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const { calls } = await fixtureJson<FixtureHistory>(response);
        assert.deepEqual(
          calls.map(({ outcome, unread }) => [outcome, unread]),
          [
            ['missed', true],
            ['missed', true],
            ['completed', false],
          ],
        );
        assert.equal(
          (await history(receiver, '/seen', 'PATCH', { throughId: calls[1].id })).status,
          204,
        );
        assert.deepEqual(
          (await fixtureJson<FixtureHistory>(await history(receiver))).calls.map(
            ({ unread }) => unread,
          ),
          [true, false, false],
        );
        assert.ok(
          (await fixtureJson<FixtureHistory>(await history(sender))).calls.every(
            ({ direction, unread }) => direction === 'outgoing' && !unread,
          ),
        );
        assert.equal((await history(sender, '?cursor=invalid')).status, 400);

        const now = new Date();
        await VoiceCall.insertMany(
          Array.from({ length: 21 }, () => ({
            callId: randomUUID(),
            conversationId: direct._id,
            users: [sender._id, receiver._id],
            active: false,
            startedAt: now,
            endedAt: now,
            outcome: 'cancelled',
            purgeAt: new Date(now.getTime() + 60_000),
          })),
        );
        const firstPage = await fixtureJson<FixtureHistory>(await history(receiver));
        const finalPage = await fixtureJson<FixtureHistory>(
          await history(receiver, `?cursor=${firstPage.nextCursor}`),
        );
        assert.equal(firstPage.calls.length, 20);
        assert.equal(finalPage.calls.length, 4);
        assert.equal(finalPage.nextCursor, null);
        assert.equal(
          new Set([...firstPage.calls, ...finalPage.calls].map(({ id }) => id)).size,
          24,
        );

        const transient = await startBackend(cwd, databaseUrl, secret, children);
        const lostCaller = await connect(transient, sender, []);
        const interruptedId = randomUUID();
        const recovered = voiceEvent(live, 'history');
        assert.equal((await start(lostCaller, direct.id, interruptedId)).ok, true);
        await transient.stop();
        await VoiceCall.updateOne(
          { callId: interruptedId },
          { $set: { nextDeadline: new Date(0) } },
        );
        const event = await recovered;
        assert.equal(event.outcome, 'missed');
        assert.ok(await VoiceCall.exists({ _id: event.id, callId: interruptedId, active: false }));

        const duringOutage = await connect(left, sender, []);
        const retryId = randomUUID();
        const stillRinging = voiceEvent(live, 'incoming');
        assert.equal((await start(duringOutage, direct.id, retryId)).ok, true);
        assert.equal((await stillRinging).callId, retryId);
        assert.equal((await sendVoice(duringOutage, 'end', { callId: retryId })).ok, true);
      },
    );

    const send = async (
      backend: FixtureBackend,
      content: string,
      clientMessageId: string,
      replyToId?: string,
    ) => {
      const response = await fetch(`${backend.address}/api/messages/group`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor(sender)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          conversationId: conversation.id,
          content,
          clientMessageId,
          replyToId,
        }),
      });
      const data = await fixtureJson<{ message: FixtureMessage }>(response);
      assert.ok([200, 201].includes(response.status), JSON.stringify(data));
      return { status: response.status, message: data.message };
    };
    const repeated = randomUUID();
    const first = await send(left, 'cross-instance', repeated);
    await waitFor(
      () => seen.some(({ _id }) => _id === first.message._id),
      'delivery from left to right',
    );
    assert.equal((await send(right, 'cross-instance', repeated)).status, 200);
    const committed = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        send(index % 2 ? right : left, `concurrent ${index}`, randomUUID()),
      ),
    );
    await left.stop();
    try {
      await waitFor(
        () => seen.length >= 11,
        'all committed messages after the left instance stops',
      );
    } catch (error) {
      const pending = await MessageOutbox.countDocuments({ conversationId: conversation._id });
      t.diagnostic(
        `Delivered sequences: ${seen.map(({ sequence }) => sequence).join(', ')}. Pending outbox entries: ${pending}.`,
      );
      throw error;
    }
    await waitFor(
      async () => !(await MessageOutbox.exists({ conversationId: conversation._id })),
      'outbox drain',
    );
    assert.equal(new Set(seen.map(({ _id }) => _id)).size, seen.length);
    assert.equal(foreign.length, 0);
    assert.deepEqual(
      committed.map(({ message }) => message.sequence).sort((a, b) => a - b),
      Array.from({ length: 10 }, (_, index) => index + 2),
    );

    live.disconnect();
    for (let index = 0; index < 5; index++) await send(right, `offline ${index}`, randomUUID());
    const replacement = await startBackend(cwd, databaseUrl, secret, children);
    const reconnected: FixtureMessage[] = [];
    const receiving = await connect(replacement, receiver, reconnected);
    const history = await fetch(
      `${replacement.address}/api/conversations/${conversation.id}/messages`,
      {
        headers: { Authorization: `Bearer ${tokenFor(receiver)}` },
      },
    );
    assert.equal(history.status, 200);
    const { messages } = await fixtureJson<{ messages: FixtureMessage[] }>(history);
    assert.deepEqual(
      messages.map(({ sequence }) => sequence),
      Array.from({ length: 16 }, (_, index) => index + 1),
    );
    assert.equal(new Set(messages.map(({ _id }) => _id)).size, 16);
    const after = await send(right, 'after reconnect', randomUUID());
    await waitFor(
      () => reconnected.some(({ _id }) => _id === after.message._id),
      'live delivery to the replacement',
    );

    const replies = await send(right, 'Reply across nodes', randomUUID(), first.message._id);
    assert.equal(replies.message.replyTo?.preview, 'cross-instance');
    await waitFor(
      () =>
        reconnected.some(
          ({ _id, replyTo }) => _id === replies.message._id && replyTo?._id === first.message._id,
        ),
      'live reply with its original',
    );
    const changes: FixtureMessage[] = [];
    receiving.on('message-updated', ({ message }: { message: FixtureMessage }) =>
      changes.push(message),
    );
    const original = `${right.address}/api/conversations/${conversation.id}/messages/${first.message._id}`;
    const mutate = (method: string, user: FixtureUser, body: object) =>
      fetch(original, {
        method,
        headers: { Authorization: `Bearer ${tokenFor(user)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await mutate('PATCH', receiver, { content: 'Foreign edit', revision: 0 })).status,
      403,
    );
    assert.equal(
      (await mutate('PATCH', sender, { content: 'Updated original', revision: 0 })).status,
      200,
    );
    await waitFor(
      () =>
        changes.some(({ content, revision }) => content === 'Updated original' && revision === 1),
      'edit delivered across instances',
    );
    assert.equal(
      (await mutate('PATCH', sender, { content: 'Stale edit', revision: 0 })).status,
      409,
    );
    assert.equal((await mutate('DELETE', sender, { revision: 1 })).status, 200);
    assert.equal((await mutate('DELETE', sender, { revision: 1 })).status, 200);
    await waitFor(
      () => changes.some(({ deletedAt, revision }) => deletedAt && revision === 2),
      'delete delivered across instances',
    );
    const replay = await send(right, 'cross-instance', repeated);
    assert.equal(replay.status, 200);
    assert.ok(replay.message.deletedAt);
    assert.equal(replay.message.content, '');
    assert.equal(replay.message.sendFingerprint, undefined);
    const context = await fetch(`${original}/context`, {
      headers: { Authorization: `Bearer ${tokenFor(receiver)}` },
    });
    assert.equal(context.status, 200);
    const latestHistory = await fetch(
      `${right.address}/api/conversations/${conversation.id}/messages`,
      {
        headers: { Authorization: `Bearer ${tokenFor(receiver)}` },
      },
    );
    const reply = (await fixtureJson<{ messages: FixtureMessage[] }>(latestHistory)).messages.find(
      ({ _id }) => _id === replies.message._id,
    );
    assert.equal(reply?.replyTo?.preview, 'Message deleted');
    assert.equal(reply?.replyTo?.revision, 2);
    t.diagnostic(
      '11 live before/after process stop, 5 recovered from history, 1 live after reconnect',
    );
  },
);

test(
  'a scheduled message survives backend downtime and is sent once on restart',
  {
    skip: !port,
    timeout: 30_000,
  },
  async (t) => {
    assert.match(requireValue(port), /^\d+$/);
    const database = `chime_schedule_restart_${randomUUID().replaceAll('-', '')}`;
    const databaseUrl = `mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`;
    const secret = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), 'chime-schedule-restart-'));
    const children: (() => Promise<void>)[] = [];
    t.after(async () => {
      await Promise.all(children.map((stop) => stop()));
      try {
        if (mongoose.connection.db?.databaseName === database)
          await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
        await rmdir(cwd);
      }
    });
    await mongoose.connect(databaseUrl);
    const [sender, recipient] = await User.create(
      ['sender', 'recipient'].map((username) => ({
        username,
        email: username + '@example.test',
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    const sessionFor = await createFixtureSessionIds([sender._id, recipient._id]);
    const bearer = (user: FixtureUser) =>
      `Bearer ${jwt.sign({ userId: user._id, sid: sessionFor(user._id) }, secret)}`;
    const group = await Conversation.create({
      type: 'group',
      group: { name: 'Restart fixture', ownerId: sender._id },
      participants: [sender, recipient].map(({ _id }) => ({ userId: _id })),
    });
    const before = await startBackend(cwd, databaseUrl, secret, children);
    const sendAt = new Date(Date.now() + 3500);
    const response = await fetch(
      `${before.address}/api/conversations/${group.id}/scheduled-messages`,
      {
        method: 'POST',
        headers: { Authorization: bearer(sender), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'Schedule survives backend downtime',
          sendAt: sendAt.toISOString(),
          clientRequestId: randomUUID(),
        }),
      },
    );
    assert.equal(response.status, 201);
    const { item } = await fixtureJson<{ item: { id: string } }>(response);
    await before.stop();
    assert.equal((await ScheduledMessage.findById(item.id).orFail()).status, 'pending');
    await delay(Math.max(0, sendAt.getTime() + 100 - Date.now()));
    assert.equal(await Message.countDocuments({ conversationId: group._id }), 0);

    const [after] = await Promise.all([
      startBackend(cwd, databaseUrl, secret, children),
      startBackend(cwd, databaseUrl, secret, children),
    ]);
    await waitFor(
      async () => (await ScheduledMessage.findById(item.id).lean())?.status === 'sent',
      'scheduled delivery after restart',
    );
    assert.equal(await Message.countDocuments({ conversationId: group._id }), 1);
    const history = await fetch(`${after.address}/api/conversations/${group.id}/messages`, {
      headers: { Authorization: bearer(recipient) },
    });
    assert.equal(history.status, 200);
    const { messages } = await fixtureJson<{ messages: FixtureMessage[] }>(history);
    assert.deepEqual(
      messages.map(({ content }) => content),
      ['Schedule survives backend downtime'],
    );
  },
);
