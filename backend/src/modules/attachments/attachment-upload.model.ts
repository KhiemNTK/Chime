import mongoose from 'mongoose';

const { Schema } = mongoose;
const uploadSchema = new Schema({
  conversationId: { type: Schema.Types.ObjectId, required: true },
  senderId: { type: Schema.Types.ObjectId, required: true },
  clientMessageId: { type: String, required: true },
  name: { type: String, required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true },
  checksum: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: true },
});

export default mongoose.model('AttachmentUpload', uploadSchema);
