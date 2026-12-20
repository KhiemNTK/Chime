import { extname } from 'node:path';
import AttachmentUpload from '#app/models/AttachmentUpload';
import Message from '#app/models/Message';
import { HttpError } from '#app/services/auth.service';
import { requireConversationMember } from '#app/services/conversation.service';
import { signDownload, signUpload, verifyUpload } from '#app/libs/attachmentStorage';

const contentTypes = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.pdf', 'application/pdf'],
  ['.txt', 'text/plain'],
  ['.zip', 'application/zip'],
]);

export const createAttachmentUpload = async (conversationId, senderId, fields) => {
  await requireConversationMember(conversationId, senderId);
  const contentType = contentTypes.get(extname(fields.name).toLowerCase());
  if (!contentType) throw new HttpError(400, 'This file type is not supported');
  const upload = new AttachmentUpload({
    ...fields,
    conversationId,
    senderId,
    contentType,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  const post = await signUpload(upload);
  await upload.save();
  return { attachmentId: upload._id, ...post };
};

export const prepareAttachment = async (
  conversationId,
  senderId,
  attachmentId,
  clientMessageId,
) => {
  const upload = await AttachmentUpload.findOne({
    _id: attachmentId,
    conversationId,
    senderId,
    clientMessageId,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (upload) await verifyUpload(upload);
  return upload;
};

export const consumeAttachment = async (upload, session) => {
  if (
    !upload ||
    !(
      await AttachmentUpload.deleteOne(
        {
          _id: upload._id,
          expiresAt: { $gt: new Date() },
        },
        { session },
      )
    ).deletedCount
  ) {
    throw new HttpError(410, 'Upload expired or is unavailable. Upload the file again.');
  }
  const { _id, name, contentType, size } = upload;
  return { _id, name, contentType, size };
};

export const getAttachmentUrl = async (conversationId, messageId, userId, preview) => {
  await requireConversationMember(conversationId, userId);
  const message = await Message.findOne({ _id: messageId, conversationId, deletedAt: null })
    .select('attachment')
    .lean();
  if (!message?.attachment) throw new HttpError(404, 'Attachment not found');
  return { url: await signDownload(message.attachment, preview) };
};
