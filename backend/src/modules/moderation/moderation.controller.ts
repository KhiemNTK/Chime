import {
  reportSchema,
  queueSchema,
  decisionSchema,
} from '#app/modules/moderation/dto/moderation.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response } from 'express';
import { objectIdSchema } from '#app/shared/identifiers';
import {
  listReports,
  reportMessage,
  resolveReport,
} from '#app/modules/moderation/moderation.service';

export const submitReport = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const { reportId, created } = await reportMessage(
    conversationId,
    messageId,
    authenticatedUser(req)._id,
    reportSchema.parse(req.body),
  );
  return res.status(created ? 201 : 200).json({ reportId, created });
};

export const reviewQueue = async (req: Request, res: Response) => {
  const page = await listReports(authenticatedUser(req)._id, queueSchema.parse(req.query));
  return res.set('Cache-Control', 'no-store').json(page);
};

export const reviewReport = async (req: Request, res: Response) => {
  await resolveReport(
    objectIdSchema.parse(req.params.reportId),
    authenticatedUser(req)._id,
    decisionSchema.parse(req.body),
  );
  return res.sendStatus(204);
};
