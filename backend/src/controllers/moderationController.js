import { z } from 'zod';
import { reportReasons } from '#app/models/MessageReport';
import { objectIdSchema } from '#app/validations/conversation.validation';
import { listReports, reportMessage, resolveReport } from '#app/services/moderation.service';

const reportSchema = z.object({
  reason: z.enum(reportReasons),
  details: z.string().trim().max(500).optional(),
});
const queueSchema = z.object({
  status: z.enum(['open', 'resolved', 'dismissed']).default('open'),
  cursor: objectIdSchema.optional(),
});
const decisionSchema = z.object({
  action: z.enum(['remove', 'dismiss']),
  note: z.string().trim().min(1).max(500),
});

export const submitReport = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const { reportId, created } = await reportMessage(
    conversationId,
    messageId,
    req.user._id,
    reportSchema.parse(req.body),
  );
  return res.status(created ? 201 : 200).json({ reportId, created });
};

export const reviewQueue = async (req, res) => {
  const page = await listReports(queueSchema.parse(req.query));
  return res.set('Cache-Control', 'no-store').json(page);
};

export const reviewReport = async (req, res) => {
  await resolveReport(
    objectIdSchema.parse(req.params.reportId),
    req.user._id,
    decisionSchema.parse(req.body),
  );
  return res.sendStatus(204);
};
