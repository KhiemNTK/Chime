import mongoose from 'mongoose';

const { Schema } = mongoose;
const outboxSchema = new Schema({
  _id: { type: Schema.Types.ObjectId, required: true },
  conversationId: { type: Schema.Types.ObjectId, required: true },
  messageId: { type: Schema.Types.ObjectId },
  kind: { type: String, enum: ['message-updated'] },
  recipients: { type: [Schema.Types.ObjectId], required: true },
});

export default mongoose.model('MessageOutbox', outboxSchema);
