import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { attachmentUploadSchema } from '#app/modules/attachments/dto/attachment.dto';
import { objectIdSchema } from '#app/shared/identifiers';
import {
  createAttachmentUpload,
  getAttachmentUrl,
} from '#app/modules/attachments/attachment.service';

const disposition = z.enum(['download', 'preview']).default('download');

export const startAttachmentUpload = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const fields = attachmentUploadSchema.parse(req.body);
  const upload = await createAttachmentUpload(conversationId, authenticatedUser(req)._id, fields);
  return res.set('Cache-Control', 'no-store').status(201).json(upload);
};

export const downloadAttachment = async (req: Request, res: Response) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const preview = disposition.parse(req.query.disposition) === 'preview';
  const result = await getAttachmentUrl(
    conversationId,
    messageId,
    authenticatedUser(req)._id,
    preview,
  );
  return res.set('Cache-Control', 'no-store').json(result);
};
