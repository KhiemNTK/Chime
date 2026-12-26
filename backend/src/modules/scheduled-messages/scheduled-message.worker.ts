import mongoose from 'mongoose';
import { HttpError } from '#app/shared/http-error';
import { processMessageCreation } from '#app/modules/messages/message-presentation';
import {
  requireMessageConversation,
  requireMessageReply,
} from '#app/modules/messages/message-send-access';
import User from '#app/modules/users/user.model';
import ScheduledMessage, {
  type ScheduledFailureReason,
  type ScheduledMessageDocument,
  type ScheduledMessageRecord,
} from '#app/modules/scheduled-messages/scheduled-message.model';

type Candidate = Pick<ScheduledMessageRecord, '_id' | 'senderId' | 'conversationId' | 'attempts'>;
type OnChange = (senderId: string, conversationId: string) => void;
const batchSize = 16;
const maxAttempts = 8;

const dueJob = (candidate: Candidate, cutoff: Date) => ({
  _id: candidate._id,
  status: 'pending' as const,
  availableAt: { $lte: cutoff },
  sendAt: { $lte: cutoff },
  attempts: candidate.attempts,
});

const fail = async (
  job: ScheduledMessageDocument,
  reason: ScheduledFailureReason,
  session: mongoose.ClientSession,
) => {
  job.status = 'failed';
  job.failureReason = reason;
  job.completedAt = new Date();
  job.availableAt = undefined;
  await job.save({ session });
  return true;
};

const deliver = (candidate: Candidate, cutoff: Date) =>
  mongoose.connection.transaction(
    async (session) => {
      // This write serializes both competing workers and a concurrent cancellation.
      const job = await ScheduledMessage.findOneAndUpdate(
        dueJob(candidate, cutoff),
        { $inc: { attempts: 1 } },
        { new: true, session },
      );
      if (!job) return false;
      if (!job.content) return fail(job, 'delivery-failed', session);
      if (!(await User.exists({ _id: job.senderId }).session(session)))
        return fail(job, 'conversation-unavailable', session);

      let conversation;
      try {
        conversation = await requireMessageConversation(job.conversationId, job.senderId, session, {
          lockFriendship: true,
        });
      } catch (error) {
        if (error instanceof HttpError && error.status < 500)
          return fail(job, 'conversation-unavailable', session);
        throw error;
      }
      try {
        await requireMessageReply(job.conversationId, job.replyToId, session);
      } catch (error) {
        if (error instanceof HttpError && error.status === 404)
          return fail(job, 'reply-unavailable', session);
        throw error;
      }

      const { message } = await processMessageCreation(
        conversation,
        job.senderId,
        job.content,
        session,
        undefined,
        undefined,
        job.replyToId ?? undefined,
      );
      // The message, sequence, unread counts, outbox entry and job state commit together.
      job.status = 'sent';
      job.messageId = message._id;
      job.completedAt = new Date();
      job.availableAt = undefined;
      job.content = undefined;
      job.replyToId = undefined;
      await job.save({ session });
      return true;
    },
    { writeConcern: { w: 'majority' }, maxCommitTimeMS: 3000 },
  );

const recordFailedAttempt = async (candidate: Candidate, cutoff: Date, error: unknown) => {
  const attempts = candidate.attempts + 1;
  const exhausted = attempts >= maxAttempts;
  const set = exhausted
    ? { status: 'failed', failureReason: 'delivery-failed', completedAt: new Date() }
    : {
        availableAt: new Date(
          Math.max(Date.now(), cutoff.getTime()) +
            Math.min(5000 * 2 ** candidate.attempts, 300_000),
        ),
      };
  const updated = await ScheduledMessage.updateOne(
    dueJob(candidate, cutoff),
    { $inc: { attempts: 1 }, $set: set, ...(exhausted && { $unset: { availableAt: 1 } }) },
    { writeConcern: { w: 'majority' } },
  );
  if (updated.modifiedCount) {
    console.error('Scheduled message attempt failed', {
      jobId: String(candidate._id),
      attempts,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
  }
  return exhausted && Boolean(updated.modifiedCount);
};

export const dispatchScheduledMessages = async (
  cutoff = new Date(),
  onChange?: OnChange,
  shouldStop?: () => boolean,
) => {
  const candidates = await ScheduledMessage.find({
    status: 'pending',
    availableAt: { $lte: cutoff },
    sendAt: { $lte: cutoff },
  })
    .select('senderId conversationId attempts')
    .sort({ availableAt: 1, _id: 1 })
    .limit(batchSize)
    .maxTimeMS(3000)
    .lean();
  for (const candidate of candidates) {
    if (shouldStop?.()) break;
    const completed = await deliver(candidate, cutoff).catch((error) =>
      recordFailedAttempt(candidate, cutoff, error),
    );
    if (completed) onChange?.(String(candidate.senderId), String(candidate.conversationId));
  }
  return candidates.length;
};

export const startScheduledMessageWorker = (onChange: OnChange) => {
  let stopping = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let task: Promise<void>;
  const run = async () => {
    let delay = 1000;
    try {
      const count = await dispatchScheduledMessages(new Date(), onChange, () => stopping);
      failures = 0;
      if (count === batchSize) delay = 0;
    } catch (error) {
      delay = Math.min(1000 * 2 ** failures++, 30_000);
      console.error(
        'Scheduled message worker failed',
        error instanceof Error ? error.name : 'UnknownError',
      );
    } finally {
      if (!stopping)
        timer = setTimeout(() => {
          task = run();
        }, delay);
    }
  };
  task = run();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await task;
  };
};
