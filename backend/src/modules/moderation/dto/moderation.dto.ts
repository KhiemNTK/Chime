import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';
import { reportReasons } from '#app/modules/moderation/message-report.model';

export const reportSchema = z.object({
  reason: z.enum(reportReasons),
  details: z.string().trim().max(500).optional(),
});
export const queueSchema = z.object({
  status: z.enum(['open', 'resolved', 'dismissed']).default('open'),
  cursor: objectIdSchema.optional(),
});
export const decisionSchema = z.object({
  action: z.enum(['remove', 'dismiss']),
  note: z.string().trim().min(1).max(500),
});

export type ReportInput = z.output<typeof reportSchema>;
export type ReportQueueQuery = z.output<typeof queueSchema>;
export type ReportDecisionInput = z.output<typeof decisionSchema>;
