import 'dotenv/config';
import { closeDatabase, connectDB } from '#app/libs/db';
import { deleteUpload } from '#app/libs/attachmentStorage';
import AttachmentUpload from '#app/models/AttachmentUpload';

try {
  await connectDB();
  // Leave a grace period for POST requests accepted shortly before their policy expired.
  const expired = { $lt: new Date(Date.now() - 60 * 60 * 1000) };
  const uploads = await AttachmentUpload.find({ expiresAt: expired })
    .select('_id')
    .sort({ expiresAt: 1 })
    .limit(500)
    .lean();
  let cleaned = 0;
  for (const { _id } of uploads) {
    try {
      await deleteUpload(_id);
      await AttachmentUpload.deleteOne({ _id, expiresAt: expired });
      cleaned++;
    } catch (error) {
      console.error(`Attachment cleanup failed for ${_id}: ${error.name}`);
      process.exitCode = 1;
    }
  }
  console.log(`Cleaned ${cleaned} of ${uploads.length} expired attachment uploads`);
} finally {
  await closeDatabase();
}
