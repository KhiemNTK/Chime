import { assertAllowed } from '#app/modules/authorization/ability';
import type {
  ReportInput,
  ReportQueueQuery,
  ReportDecisionInput,
} from '#app/modules/moderation/dto/moderation.dto';
import type { Types } from 'mongoose';
import type { EntityId, PublicUser } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import MessageReport from '#app/modules/moderation/message-report.model';
import User from '#app/modules/users/user.model';
import { HttpError } from '#app/shared/http-error';
import { removeReportedMessage } from '#app/modules/messages/message-mutation.service';

const pageSize = 20;

export const reportMessage = async (
  conversationId: EntityId,
  messageId: EntityId,
  reporterId: EntityId,
  fields: ReportInput,
) => {
  const isMember = await Conversation.exists({
    _id: conversationId,
    'participants.userId': reporterId,
  });
  if (!isMember) throw new HttpError(404, 'Conversation not found');
  const lookup = { messageId, reporterId };
  const message = await Message.findOne({ _id: messageId, conversationId })
    .select('senderId content attachment._id revision deletedAt')
    .lean();
  if (!message) throw new HttpError(404, 'Message not found');
  if (message.senderId.equals(reporterId))
    throw new HttpError(400, 'You cannot report your own message');
  if (message.deletedAt) {
    const existing = await MessageReport.exists(lookup);
    if (existing) return { reportId: existing._id, created: false };
    throw new HttpError(404, 'Message is no longer available');
  }

  try {
    const report = await MessageReport.create({
      ...lookup,
      conversationId,
      senderId: message.senderId,
      ...fields,
      evidence: {
        content: (message.content ?? '').slice(0, 2000),
        hadAttachment: !!message.attachment,
        revision: message.revision ?? 0,
      },
    });
    return { reportId: report._id, created: true };
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await MessageReport.exists(lookup);
    if (!existing) throw error;
    return { reportId: existing._id, created: false };
  }
};

export const listReports = async (actorId: EntityId, { status, cursor }: ReportQueueQuery) => {
  const actor = await User.findById(actorId).select('role').lean();
  assertAllowed(
    { id: actorId, role: actor?.role },
    'reviewReports',
    'Report',
    'Moderator access required',
  );
  const reports = await MessageReport.find({ status, ...(cursor && { _id: { $lt: cursor } }) })
    .sort({ _id: -1 })
    .limit(pageSize + 1)
    .lean();
  const hasMore = reports.length > pageSize;
  if (hasMore) reports.pop();
  await MessageReport.populate(
    reports,
    ['reporterId', 'senderId', 'decision.actorId'].map((path) => ({
      path,
      select: 'username displayName',
      options: { lean: true },
      transform: (user: PublicUser | null, id: EntityId) => user ?? { _id: id },
    })),
  );
  return { reports, nextCursor: hasMore ? (reports.at(-1)?._id ?? null) : null };
};

export const resolveReport = (
  reportId: EntityId,
  actorId: Types.ObjectId,
  { action, note }: ReportDecisionInput,
) =>
  mongoose.connection.transaction(
    async (session) => {
      const actor = await User.findById(actorId).select('role').session(session).lean();
      assertAllowed(
        { id: actorId, role: actor?.role },
        'resolveReport',
        'Report',
        'Moderator access required',
      );
      const report = await MessageReport.findById(reportId).session(session);
      if (!report) throw new HttpError(404, 'Report not found');
      if (report.status !== 'open') {
        if (
          report.decision?.actorId?.equals(actorId) &&
          report.decision.action === action &&
          report.decision.note === note
        )
          return;
        throw new HttpError(409, 'This report has already been reviewed');
      }
      report.status = action === 'remove' ? 'resolved' : 'dismissed';
      report.decision = { actorId, action, note, decidedAt: new Date() };
      await report.save({ session });
      if (action === 'remove') await removeReportedMessage(report, session);
    },
    { writeConcern: { w: 'majority' } },
  );
