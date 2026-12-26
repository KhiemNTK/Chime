import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';

export const acknowledgeMessagesSchema = z
  .strictObject({
    deliveredIds: z.array(objectIdSchema).max(100).default([]),
    readIds: z.array(objectIdSchema).max(100).default([]),
  })
  .refine(({ deliveredIds, readIds }) => {
    const count = new Set([...deliveredIds, ...readIds]).size;
    return count > 0 && count <= 100;
  }, 'Acknowledge between 1 and 100 messages');

export type AcknowledgeMessagesInput = z.output<typeof acknowledgeMessagesSchema>;
export type MessageReceiptSummary = {
  messageId: string;
  deliveredTo: string[];
  readBy: string[];
};
export type MessageReceiptsChanged = {
  conversationId: string;
  receipts: MessageReceiptSummary[];
};
