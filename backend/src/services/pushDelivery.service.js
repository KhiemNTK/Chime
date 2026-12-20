import { randomUUID } from 'node:crypto';
import Conversation from '#app/models/Conversation';
import Friend from '#app/models/Friend';
import Message from '#app/models/Message';
import VoiceCall from '#app/models/VoiceCall';
import PushDelivery from '#app/models/PushDelivery';
import PushSubscription from '#app/models/PushSubscription';
import Session from '#app/models/Session';
import User from '#app/models/User';
import { isPushEndpoint, sendPush } from '#app/libs/webPush';
import { userRoom } from '#app/socket/conversationRooms';
import { getSortedIds } from '#app/utils/messageHelper';

const batchSize = 16;
const maxAttempts = 5;
const maxAgeMs = 60 * 60 * 1000;

export const mentionNames = (content) =>
  new Set(
    Array.from(
      (content ?? '').matchAll(
        /(?:^|[^\p{L}\p{N}_@.+-])@([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)/gu,
      ),
      ([, name]) => name.toLowerCase(),
    ),
  );

export const needsPush = (conversation, message, userId) => {
  if (!conversation || !message || message.deletedAt || String(message.senderId) === userId)
    return false;
  const member = conversation.participants.find(({ userId: id }) => String(id) === userId);
  return (
    !!member &&
    !member.pushMuted &&
    (conversation.unreadCounts?.[userId] ?? 0) > 0 &&
    (message.sequence === undefined || message.sequence > (member.lastReadSequence ?? 0))
  );
};

export const enqueuePushDeliveries = async (events, byConversation, byMessage, session) => {
  const candidates = [];
  const recipientIds = new Set();
  for (const event of events) {
    if (event.kind) continue;
    const conversation = byConversation.get(String(event.conversationId));
    const message = byMessage.get(String(event._id));
    const expiresAt = new Date((message?.createdAt.getTime() ?? 0) + maxAgeMs);
    if (expiresAt <= new Date()) continue;
    const recipients = event.recipients
      .map(String)
      .filter((id) => needsPush(conversation, message, id));
    if (!recipients.length) continue;
    recipients.forEach((id) => recipientIds.add(id));
    candidates.push({ message, recipients, expiresAt, names: mentionNames(message.content) });
  }
  if (!candidates.length) return;

  const now = new Date();
  const subscriptions = await PushSubscription.find({
    userId: { $in: [...recipientIds] },
    expiresAt: { $gt: now },
  })
    .select('userId')
    .session(session)
    .lean();
  if (!subscriptions.length) return;
  const byUser = new Map();
  for (const subscription of subscriptions) {
    const key = String(subscription.userId);
    if (!byUser.has(key)) byUser.set(key, []);
    byUser.get(key).push(subscription._id);
  }
  const names = new Set(candidates.flatMap(({ names }) => [...names]));
  const mentionedUsers = names.size
    ? await User.find({
        _id: { $in: [...byUser.keys()] },
        username: { $in: [...names] },
      })
        .select('username')
        .session(session)
        .lean()
    : [];
  const usernames = new Map(mentionedUsers.map(({ _id, username }) => [String(_id), username]));
  const deliveries = candidates.flatMap(({ message, recipients, expiresAt, names }) =>
    recipients.flatMap((userId) =>
      (byUser.get(userId) ?? []).map((subscriptionId) => ({
        messageId: message._id,
        subscriptionId,
        mention: names.has(usernames.get(userId)),
        availableAt: now,
        expiresAt,
      })),
    ),
  );
  if (deliveries.length) await PushDelivery.insertMany(deliveries, { session });
};

const claimDeliveries = async () => {
  const now = new Date();
  const available = { availableAt: { $lte: now }, expiresAt: { $gt: now } };
  const candidates = await PushDelivery.find(available)
    .sort({ availableAt: 1, _id: 1 })
    .limit(batchSize)
    .select('_id')
    .lean();
  if (!candidates.length) return [];
  const filter = { _id: { $in: candidates.map(({ _id }) => _id) } };
  const lease = randomUUID();
  await PushDelivery.updateMany(
    { ...filter, ...available },
    {
      $set: {
        lease,
        availableAt: new Date(now.getTime() + 30_000),
      },
    },
  );
  return PushDelivery.find({ ...filter, lease }).lean();
};

const reschedule = async (job, filter, error) => {
  const code = error.statusCode;
  if ((code && code < 500 && code !== 429 && code !== 408) || job.attempts + 1 >= maxAttempts) {
    await PushDelivery.deleteOne(filter);
    return;
  }
  const retryAfter = error.headers?.['retry-after'];
  const headerMs =
    typeof retryAfter === 'string' && /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter ?? '') - Date.now();
  const wait = Math.max(2000 * 2 ** job.attempts, Number.isFinite(headerMs) ? headerMs : 0);
  const availableAt = new Date(Date.now() + wait);
  if (availableAt >= job.expiresAt) {
    await PushDelivery.deleteOne(filter);
    return;
  }
  await PushDelivery.updateOne(filter, {
    $set: { availableAt },
    $inc: { attempts: 1 },
    $unset: { lease: 1 },
  });
};

export const dispatchPushBatch = async ({ config, onlineUsers, deliver = sendPush }) => {
  const jobs = await claimDeliveries();
  if (!jobs.length) return 0;
  const callIds = jobs
    .filter(({ kind }) => kind === 'missed-call')
    .map(({ messageId }) => messageId);
  const messageIds = jobs.filter(({ kind }) => !kind).map(({ messageId }) => messageId);
  const [subscriptions, messages, sessions, calls] = await Promise.all([
    PushSubscription.find({
      _id: { $in: jobs.map(({ subscriptionId }) => subscriptionId) },
      expiresAt: { $gt: new Date() },
    }).lean(),
    messageIds.length
      ? Message.find({ _id: { $in: messageIds }, deletedAt: null })
          .select('conversationId senderId sequence')
          .lean()
      : [],
    Session.find({
      _id: { $in: jobs.map(({ subscriptionId }) => subscriptionId) },
      expiresAt: { $gt: new Date() },
    })
      .select('userId')
      .lean(),
    callIds.length
      ? VoiceCall.find({ _id: { $in: callIds }, active: false, outcome: 'missed', seenAt: null })
          .select('conversationId users')
          .lean()
      : [],
  ]);
  const pair = (users) => getSortedIds(...users.map(String));
  const pairs = calls.map(({ users }) => {
    const [userA, userB] = pair(users);
    return { userA, userB };
  });
  const [conversations, friendships] = await Promise.all([
    Conversation.find({
      _id: { $in: [...messages, ...calls].map(({ conversationId }) => conversationId) },
    })
      .select('type participants unreadCounts')
      .lean(),
    pairs.length
      ? Friend.find({ status: 'accepted', $or: pairs }).select('userA userB').lean()
      : [],
  ]);
  const allowedPairs = new Set(
    friendships.map(({ userA, userB }) => pair([userA, userB]).join(':')),
  );
  const index = (items) => new Map(items.map((item) => [String(item._id), item]));
  const bySubscription = index(subscriptions);
  const byMessage = index(messages);
  const byCall = index(calls);
  const bySession = index(sessions);
  const byConversation = index(conversations);

  const eligible = jobs.map((job) => {
    const subscription = bySubscription.get(String(job.subscriptionId));
    const active = bySession.get(String(job.subscriptionId));
    const message = byMessage.get(String(job.messageId));
    const call = byCall.get(String(job.messageId));
    const userId = subscription && String(subscription.userId);
    const source = job.kind === 'missed-call' ? call : message;
    const conversation = source && byConversation.get(String(source.conversationId));
    const eligibleSource =
      job.kind === 'missed-call'
        ? call &&
          String(call.users[1]) === userId &&
          conversation?.type === 'direct' &&
          conversation.participants.some(
            ({ userId: id, pushMuted }) => String(id) === userId && !pushMuted,
          ) &&
          allowedPairs.has(pair(call.users).join(':'))
        : needsPush(conversation, message, userId);
    const valid =
      active &&
      String(active.userId) === userId &&
      isPushEndpoint(subscription.endpoint) &&
      eligibleSource;
    return { job, subscription, source, userId, valid };
  });
  const offlineCandidates = [
    ...new Set(
      eligible
        .filter(({ job, valid }) => valid && !job.kind && !job.mention)
        .map(({ userId }) => userId),
    ),
  ];
  const online = offlineCandidates.length
    ? await onlineUsers(offlineCandidates).catch(() => null)
    : new Set();
  await Promise.all(
    eligible.map(async ({ job, subscription, source, userId, valid }) => {
      const filter = { _id: job._id, lease: job.lease };
      const requiresOffline = !job.kind && !job.mention;
      if (!valid || (requiresOffline && online?.has(userId))) {
        await PushDelivery.deleteOne(filter);
        return;
      }
      if (requiresOffline && !online) {
        // Presence outages are not evidence that recipients are offline.
        await reschedule(job, filter, {});
        return;
      }
      const ttl = Math.floor((job.expiresAt.getTime() - Date.now()) / 1000);
      if (ttl <= 0) {
        await PushDelivery.deleteOne(filter);
        return;
      }
      try {
        await deliver(
          subscription,
          {
            conversationId: String(source.conversationId),
            messageId: String(source._id),
            ...(job.kind ? { kind: job.kind } : { mention: job.mention }),
          },
          config,
          ttl,
        );
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await PushSubscription.deleteOne({
            _id: subscription._id,
            updatedAt: subscription.updatedAt,
          });
        }
        await reschedule(job, filter, error);
        return;
      }
      await PushDelivery.deleteOne(filter);
    }),
  );
  return jobs.length;
};

export const startPushDispatcher = (io, config) => {
  let stop = false;
  let timer;
  let task;
  const onlineUsers = async (ids) => {
    const sockets = await io.in(ids.map(userRoom)).fetchSockets();
    return new Set(sockets.map((socket) => socket.data.userId));
  };
  const run = async () => {
    let wait = 1000;
    try {
      if ((await dispatchPushBatch({ config, onlineUsers })) === batchSize) wait = 0;
    } catch {
      console.error('Browser notification dispatch failed');
      wait = 5000;
    } finally {
      if (!stop)
        timer = setTimeout(() => {
          task = run();
        }, wait);
    }
  };
  task = run();
  return async () => {
    stop = true;
    clearTimeout(timer);
    await task;
  };
};
