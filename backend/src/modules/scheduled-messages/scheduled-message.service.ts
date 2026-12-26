import {
  assertAllowed,
  conversationSubject,
  ownedSubject,
  ownerScope,
} from '#app/modules/authorization/ability';
import mongoose from 'mongoose';
import type { EntityId } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import { HttpError } from '#app/shared/http-error';
import { requireConversationMember } from '#app/modules/conversations/conversation.service';
import { retryDirectPairConflict } from '#app/modules/conversations/direct-conversation.service';
import { messageSendFingerprint } from '#app/modules/messages/message-presentation';
import {
  requireMessageConversation,
  requireMessageReply,
} from '#app/modules/messages/message-send-access';
import ScheduledMessage, {
  type ScheduledMessageRecord,
} from '#app/modules/scheduled-messages/scheduled-message.model';
import type {
  CreateScheduledMessageInput,
  ListScheduledMessagesInput,
} from '#app/modules/scheduled-messages/dto/scheduled-message.dto';

const pageSize = 20;
const maxScheduleDelayMs = 30 * 24 * 60 * 60 * 1000;

const publicSchedule = (job: ScheduledMessageRecord) => ({
  id: String(job._id),
  content: job.content ?? null,
  sendAt: job.sendAt,
  status: job.status,
  completedAt: job.completedAt ?? null,
  messageId: job.messageId ? String(job.messageId) : null,
  failureReason: job.failureReason ?? null,
});

export const createScheduledMessage = async (
  conversationId: EntityId,
  senderId: EntityId,
  { content, clientRequestId, sendAt, replyToId }: CreateScheduledMessageInput,
) => {
  const identity = { conversationId, senderId, clientRequestId };
  const fingerprint = messageSendFingerprint(content, undefined, replyToId);
  const replay = (job: ScheduledMessageRecord) => {
    if (job.contentFingerprint !== fingerprint || job.sendAt.getTime() !== sendAt.getTime())
      throw new HttpError(409, 'This request ID has already been used for a different schedule');
    return { item: publicSchedule(job), created: false };
  };

  try {
    return await retryDirectPairConflict(() =>
      mongoose.connection.transaction(
        async (session) => {
          const existing = await ScheduledMessage.findOne(identity)
            .select('+contentFingerprint')
            .session(session)
            .lean();
          if (existing) return replay(existing);
          const delay = sendAt.getTime() - Date.now();
          if (delay <= 0 || delay > maxScheduleDelayMs)
            throw new HttpError(400, 'Choose a time in the next 30 days');

          const conversation = await requireMessageConversation(conversationId, senderId, session);
          assertAllowed({ id: senderId }, 'scheduleMessage', conversationSubject(conversation));
          await requireMessageReply(conversationId, replyToId, session);
          const job = new ScheduledMessage({
            ...identity,
            content,
            replyToId,
            sendAt,
            availableAt: sendAt,
            contentFingerprint: fingerprint,
          });
          await job.save({ session });
          return { item: publicSchedule(job), created: true };
        },
        { writeConcern: { w: 'majority' } },
      ),
    );
  } catch (error) {
    if (!isDuplicateKey(error) || !error.keyPattern?.clientRequestId) throw error;
    const existing = await ScheduledMessage.findOne(identity).select('+contentFingerprint').lean();
    if (!existing) throw error;
    return replay(existing);
  }
};

export const listScheduledMessages = async (
  conversationId: EntityId,
  senderId: EntityId,
  { view, cursor }: ListScheduledMessagesInput,
) => {
  await requireConversationMember(conversationId, senderId);
  const pending = view === 'pending';
  const sortField = pending ? 'sendAt' : 'completedAt';
  const comparison = pending ? '$gt' : '$lt';
  const order = pending ? 1 : -1;
  const jobs = await ScheduledMessage.find({
    conversationId,
    ...ownerScope('senderId', senderId),
    ...(pending ? { status: 'pending' } : { completedAt: { $exists: true } }),
    ...(cursor && {
      $or: [
        { [sortField]: { [comparison]: cursor[0] } },
        { [sortField]: cursor[0], _id: { [comparison]: cursor[1] } },
      ],
    }),
  })
    .select('content sendAt status completedAt messageId failureReason')
    .sort({ [sortField]: order, _id: order })
    .limit(pageSize + 1)
    .lean();

  const page = jobs.slice(0, pageSize);
  const last = page.at(-1);
  const lastTime = last?.[sortField];
  return {
    items: page.map(publicSchedule),
    nextCursor:
      last && lastTime && jobs.length > pageSize ? `${lastTime.toISOString()}~${last._id}` : null,
  };
};

export const cancelScheduledMessage = async (
  conversationId: EntityId,
  senderId: EntityId,
  id: EntityId,
) => {
  const identity = { _id: id, conversationId, ...ownerScope('senderId', senderId) };
  const owned = await ScheduledMessage.findOne(identity).select('senderId').lean();
  if (!owned) throw new HttpError(404, 'Scheduled message not found');
  assertAllowed(
    { id: senderId },
    'cancel',
    ownedSubject('ScheduledMessage', { senderId: String(owned.senderId) }),
    'Scheduled message not found',
    404,
  );
  const cancelled = await ScheduledMessage.updateOne(
    { ...identity, status: 'pending' },
    {
      $set: { status: 'cancelled', completedAt: new Date() },
      $unset: { availableAt: 1, content: 1, replyToId: 1 },
    },
    { writeConcern: { w: 'majority' } },
  );
  if (cancelled.modifiedCount) return true;
  const job = await ScheduledMessage.findOne(identity).select('status').lean();
  if (!job) throw new HttpError(404, 'Scheduled message not found');
  if (job.status !== 'cancelled')
    throw new HttpError(409, 'This message can no longer be cancelled');
  return false;
};
