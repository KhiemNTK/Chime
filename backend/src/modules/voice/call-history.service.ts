import type { ClientSession, FilterQuery } from 'mongoose';
import type { EntityId, VoiceCallRecord } from '#app/types/database';
import type { ChimeServer } from '#app/types/realtime';
import type { CallEndReason } from '#app/modules/voice/voice-call.model';
import mongoose from 'mongoose';
import {
  callHistoryCursorSchema,
  type CallHistoryPage,
} from '#app/modules/voice/dto/call-history.dto';
import Conversation from '#app/modules/conversations/conversation.model';
import VoiceCall from '#app/modules/voice/voice-call.model';
import PushDelivery from '#app/modules/notifications/push-delivery.model';
import PushSubscription from '#app/modules/notifications/push-subscription.model';
import { pushConfig } from '#app/modules/notifications/web-push';
import { HttpError } from '#app/shared/http-error';
import { userRoom } from '#app/socket/conversationRooms';

type VoiceHistoryPublisher = {
  to: (rooms: string[]) => Pick<ReturnType<ChimeServer['to']>, 'emit'>;
};

const retentionMs = 90 * 24 * 60 * 60 * 1000;
const pushMaxAge = 60 * 60 * 1000;
const sweepSize = 32;

const enqueueMissedCall = async (call: VoiceCallRecord, session: ClientSession) => {
  const { endedAt } = call;
  if (!endedAt) throw new Error('Missing call history timestamp');
  const recent = await VoiceCall.exists({
    _id: { $ne: call._id },
    conversationId: call.conversationId,
    active: false,
    'users.0': call.users[0],
    outcome: 'missed',
    endedAt: { $gte: new Date(endedAt.getTime() - 60_000) },
  }).session(session);
  if (recent) return;
  const subscriptions = await PushSubscription.find({
    userId: call.users[1],
    expiresAt: { $gt: call.endedAt },
  })
    .select('_id')
    .session(session)
    .lean();
  if (!subscriptions.length) return;
  await PushDelivery.insertMany(
    subscriptions.map(({ _id }) => ({
      messageId: call._id, // Existing push jobs use this key for their source document.
      kind: 'missed-call',
      subscriptionId: _id,
      mention: false,
      availableAt: endedAt,
      expiresAt: new Date(endedAt.getTime() + pushMaxAge),
    })),
    { session },
  );
};

export const finishVoiceCall = async (
  io: VoiceHistoryPublisher,
  filter: FilterQuery<VoiceCallRecord>,
  reason: CallEndReason,
  now = new Date(),
) => {
  const update = async (session?: ClientSession) => {
    const call = await VoiceCall.findOneAndUpdate(
      { ...filter, active: true },
      [
        {
          $set: {
            active: false,
            endedAt: now,
            purgeAt: new Date(now.getTime() + retentionMs),
            endReason: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$acceptedAt', null] }, null] },
                    { $lte: ['$nextDeadline', now] },
                    { $in: [reason, ['ended', 'disconnected']] },
                  ],
                },
                'timeout',
                reason,
              ],
            },
          },
        },
        {
          $set: {
            outcome: {
              $switch: {
                branches: [
                  { case: { $ifNull: ['$connectedAt', null] }, then: 'completed' },
                  { case: { $ifNull: ['$acceptedAt', null] }, then: 'failed' },
                  { case: { $in: ['$endReason', ['timeout', 'offline']] }, then: 'missed' },
                  { case: { $eq: ['$endReason', 'declined'] }, then: 'declined' },
                ],
                default: 'cancelled',
              },
            },
          },
        },
        { $unset: ['callerSocket', 'calleeSocket', 'callerUntil', 'calleeUntil', 'nextDeadline'] },
      ],
      { new: true, session },
    ).lean();
    if (session && call?.outcome === 'missed') await enqueueMissedCall(call, session);
    return call;
  };

  const call = pushConfig()
    ? await mongoose.connection.transaction(update, { writeConcern: { w: 'majority' } })
    : await update();
  if (!call) return null;
  if (!call.endReason || !call.outcome) throw new Error('Missing call history result');
  const rooms = call.users.map(userRoom);
  io.to(rooms).emit('voice:ended', {
    callId: call.callId,
    reason:
      call.endReason === 'timeout' && call.outcome !== 'missed' ? 'disconnected' : call.endReason,
  });
  io.to(rooms).emit('voice:history', {
    conversationId: String(call.conversationId),
    id: String(call._id),
    outcome: call.outcome,
    calleeId: String(call.users[1]),
  });
  return call;
};

export const expireVoiceCalls = async (
  io: VoiceHistoryPublisher,
  scope: FilterQuery<VoiceCallRecord> = {},
  limit = sweepSize,
) => {
  const now = new Date();
  const expired = { ...scope, active: true, nextDeadline: { $lte: now } };
  const calls = await VoiceCall.find(expired)
    .select('_id')
    .sort('nextDeadline')
    .limit(limit)
    .lean();
  await Promise.all(
    calls.map(({ _id }) => finishVoiceCall(io, { ...expired, _id }, 'timeout', now)),
  );
  return calls.length;
};

export const startVoiceCallSweep = (io: VoiceHistoryPublisher) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let task: Promise<void> | undefined;
  const run = async () => {
    let delay = 1000;
    try {
      if ((await expireVoiceCalls(io)) === sweepSize) delay = 0;
    } catch (error) {
      console.error(
        'Voice call expiration failed',
        error instanceof Error ? error.name : 'UnknownError',
      );
      delay = 5000;
    } finally {
      if (!stopped)
        timer = setTimeout(() => {
          task = run();
        }, delay);
    }
  };
  task = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await task;
  };
};

const historyScope = async (
  conversationId: EntityId,
  userId: EntityId,
): Promise<FilterQuery<VoiceCallRecord>> => {
  if (
    !(await Conversation.exists({
      _id: conversationId,
      type: 'direct',
      'participants.userId': userId,
    }))
  ) {
    throw new HttpError(404, 'Conversation not found');
  }
  return { conversationId, users: userId, active: false };
};

export const listVoiceCalls = async (
  conversationId: EntityId,
  userId: EntityId,
  cursor?: string,
): Promise<CallHistoryPage> => {
  const filter = await historyScope(conversationId, userId);
  if (cursor) {
    let key;
    try {
      key = callHistoryCursorSchema.parse(
        JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
      );
    } catch {
      throw new HttpError(400, 'Invalid call history cursor');
    }
    const endedAt = new Date(key[0]);
    filter.$or = [{ endedAt: { $lt: endedAt } }, { endedAt, _id: { $lt: key[1] } }];
  }
  const limit = 20;
  const page = await VoiceCall.find({ ...filter, purgeAt: { $gt: new Date() } })
    .sort({ endedAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  const calls = page.slice(0, limit);
  const last = calls.at(-1);
  return {
    calls: calls.map(({ _id, users, startedAt, endedAt, connectedAt, outcome, seenAt }) => ({
      id: String(_id),
      direction: String(users[0]) === String(userId) ? 'outgoing' : 'incoming',
      startedAt: startedAt.toISOString(),
      endedAt: endedAt ? endedAt.toISOString() : endedAt,
      connectedAt: connectedAt ? connectedAt.toISOString() : connectedAt,
      outcome,
      unread: outcome === 'missed' && String(users[1]) === String(userId) && !seenAt,
    })),
    nextCursor:
      page.length > limit && last?.endedAt
        ? Buffer.from(JSON.stringify([last.endedAt.toISOString(), String(last._id)])).toString(
            'base64url',
          )
        : null,
  };
};

export const seeMissedCalls = async (
  conversationId: EntityId,
  userId: EntityId,
  throughId: EntityId,
) => {
  const filter = await historyScope(conversationId, userId);
  const through = await VoiceCall.findOne({ ...filter, _id: throughId })
    .select('endedAt')
    .lean();
  if (!through?.endedAt) throw new HttpError(404, 'Call not found');
  await VoiceCall.updateMany(
    {
      ...filter,
      'users.1': userId,
      outcome: 'missed',
      seenAt: null,
      $or: [
        { endedAt: { $lt: through.endedAt } },
        { endedAt: through.endedAt, _id: { $lte: throughId } },
      ],
    },
    { $set: { seenAt: new Date() } },
  );
};
