import { randomUUID } from 'node:crypto';
import Conversation from '#app/models/Conversation';
import Message from '#app/models/Message';
import PushDelivery from '#app/models/PushDelivery';
import PushSubscription from '#app/models/PushSubscription';
import Session from '#app/models/Session';
import User from '#app/models/User';
import { isPushEndpoint, sendPush } from '#app/libs/webPush';
import { userRoom } from '#app/socket/conversationRooms';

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
  const [subscriptions, messages, sessions] = await Promise.all([
    PushSubscription.find({
      _id: { $in: jobs.map(({ subscriptionId }) => subscriptionId) },
      expiresAt: { $gt: new Date() },
    }).lean(),
    Message.find({ _id: { $in: jobs.map(({ messageId }) => messageId) }, deletedAt: null })
      .select('conversationId senderId sequence')
      .lean(),
    Session.find({
      _id: { $in: jobs.map(({ subscriptionId }) => subscriptionId) },
      expiresAt: { $gt: new Date() },
    })
      .select('userId')
      .lean(),
  ]);
  const conversations = await Conversation.find({
    _id: { $in: messages.map(({ conversationId }) => conversationId) },
  })
    .select('participants unreadCounts')
    .lean();
  const index = (items) => new Map(items.map((item) => [String(item._id), item]));
  const bySubscription = index(subscriptions);
  const byMessage = index(messages);
  const bySession = index(sessions);
  const byConversation = index(conversations);

  const eligible = jobs.map((job) => {
    const subscription = bySubscription.get(String(job.subscriptionId));
    const active = bySession.get(String(job.subscriptionId));
    const message = byMessage.get(String(job.messageId));
    const userId = subscription && String(subscription.userId);
    const conversation = message && byConversation.get(String(message.conversationId));
    const valid =
      active &&
      String(active.userId) === userId &&
      isPushEndpoint(subscription.endpoint) &&
      needsPush(conversation, message, userId);
    return { job, subscription, message, userId, valid };
  });
  const offlineCandidates = [
    ...new Set(
      eligible.filter(({ job, valid }) => valid && !job.mention).map(({ userId }) => userId),
    ),
  ];
  const online = offlineCandidates.length
    ? await onlineUsers(offlineCandidates).catch(() => null)
    : new Set();
  await Promise.all(
    eligible.map(async ({ job, subscription, message, userId, valid }) => {
      const filter = { _id: job._id, lease: job.lease };
      if (!valid || (!job.mention && online?.has(userId))) {
        await PushDelivery.deleteOne(filter);
        return;
      }
      if (!job.mention && !online) {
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
            conversationId: String(message.conversationId),
            messageId: String(message._id),
            mention: job.mention,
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
