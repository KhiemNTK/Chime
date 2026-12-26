import mongoose from 'mongoose';

const ObjectId = mongoose.Schema.Types.ObjectId;
const schema = new mongoose.Schema({
  conversationId: { type: ObjectId, required: true },
  messageId: { type: ObjectId, required: true },
  userId: { type: ObjectId, required: true },
  sessionId: { type: ObjectId, required: true },
  deliveredAt: { type: Date, required: true },
  readAt: Date,
});
schema.index({ conversationId: 1, messageId: 1, userId: 1, sessionId: 1 }, { unique: true });
export default mongoose.model('MessageReceipt', schema);
