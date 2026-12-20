import mongoose from 'mongoose';

const { Schema } = mongoose;
const outboxSchema = new Schema({
  _id: { type: Schema.Types.ObjectId, required: true },
  conversationId: { type: Schema.Types.ObjectId, required: true },
  recipients: { type: [Schema.Types.ObjectId], required: true },
});

export default mongoose.model('MessageOutbox', outboxSchema);
