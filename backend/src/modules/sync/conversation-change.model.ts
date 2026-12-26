import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  conversationId: { type: mongoose.Schema.Types.ObjectId, required: true },
  version: { type: Number, required: true },
  kind: { type: String, enum: ['created', 'updated', 'receipt', 'state', 'read'], required: true },
  messageId: mongoose.Schema.Types.ObjectId,
  expiresAt: { type: Date, required: true },
});
schema.index({ conversationId: 1, version: 1 }, { unique: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export default mongoose.model('ConversationChange', schema);
