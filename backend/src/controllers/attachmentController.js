import { z } from 'zod';
import { attachmentUploadSchema } from '#app/validations/attachment.validation';
import { objectIdSchema } from '#app/validations/conversation.validation';
import { createAttachmentUpload, getAttachmentUrl } from '#app/services/attachment.service';

const disposition = z.enum(['download', 'preview']).default('download');

export const startAttachmentUpload = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const fields = attachmentUploadSchema.parse(req.body);
  const upload = await createAttachmentUpload(conversationId, req.user._id, fields);
  return res.set('Cache-Control', 'no-store').status(201).json(upload);
};

export const downloadAttachment = async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const messageId = objectIdSchema.parse(req.params.messageId);
  const preview = disposition.parse(req.query.disposition) === 'preview';
  const result = await getAttachmentUrl(conversationId, messageId, req.user._id, preview);
  return res.set('Cache-Control', 'no-store').json(result);
};
