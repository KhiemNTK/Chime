import type { Types } from 'mongoose';
import 'dotenv/config';
import { closeDatabase, connectDB } from '#app/libs/db';
import { deleteUpload } from '#app/modules/attachments/attachment-storage';
import AttachmentUpload from '#app/modules/attachments/attachment-upload.model';
import Message from '#app/modules/messages/message.model';

const removeAttachments = async (
  candidates: { _id: Types.ObjectId; deletedAttachmentId?: Types.ObjectId | null }[],
  clear: (id: Types.ObjectId, attachmentId: Types.ObjectId) => PromiseLike<unknown>,
) => {
  let cleaned = 0;
  for (const { _id, deletedAttachmentId: storedId } of candidates) {
    const deletedAttachmentId = storedId ?? _id;
    try {
      await deleteUpload(deletedAttachmentId);
      await clear(_id, deletedAttachmentId);
      cleaned++;
    } catch (error) {
      console.error(
        `Attachment cleanup failed for ${deletedAttachmentId}: ${error instanceof Error ? error.name : 'UnknownError'}`,
      );
      process.exitCode = 1;
    }
  }
  return cleaned;
};

try {
  await connectDB();
  // Leave a grace period for POST requests accepted shortly before their policy expired.
  const expired = { $lt: new Date(Date.now() - 60 * 60 * 1000) };
  const uploads = await AttachmentUpload.find({ expiresAt: expired })
    .select('_id')
    .sort({ expiresAt: 1 })
    .limit(500)
    .lean();
  const cleaned = await removeAttachments(uploads, (_id) =>
    AttachmentUpload.deleteOne({ _id, expiresAt: expired }),
  );
  console.log(`Cleaned ${cleaned} of ${uploads.length} expired attachment uploads`);

  const deletedMessages = await Message.find({
    deletedAt: expired,
    deletedAttachmentId: { $exists: true },
  })
    .select('_id deletedAttachmentId')
    .sort({ deletedAt: 1 })
    .limit(500)
    .lean();
  const purged = await removeAttachments(deletedMessages, (_id, deletedAttachmentId) =>
    Message.updateOne(
      { _id, deletedAttachmentId },
      { $unset: { deletedAttachmentId: 1 } },
      { timestamps: false },
    ),
  );
  console.log(`Cleaned ${purged} of ${deletedMessages.length} deleted message attachments`);
} finally {
  await closeDatabase();
}
