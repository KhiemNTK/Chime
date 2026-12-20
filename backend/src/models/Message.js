import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;

const attachmentSchema = new Schema({
  _id: { type: ObjectId, required: true },
  name: { type: String, required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true },
});

const messageSchema = new Schema(
  {
    conversationId: {
      type: ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    senderId: {
      type: ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    clientMessageId: { type: String },
    sequence: { type: Number },
    content: {
      type: String,
      required() {
        return !this.attachment;
      },
      trim: true,
    },
    attachment: attachmentSchema,
    imgUrl: {
      type: String,
    },
  },
  {
    timestamps: true,
  },
);

// Compound index for efficient message pagination within a conversation
messageSchema.index({ conversationId: 1, sequence: -1, _id: -1 });
messageSchema.index(
  { conversationId: 1, content: 'text' },
  { name: 'conversation_message_search', default_language: 'none' },
);
messageSchema.index(
  { conversationId: 1, senderId: 1, clientMessageId: 1 },
  { unique: true, partialFilterExpression: { clientMessageId: { $exists: true } } },
);

const Message = mongoose.model('Message', messageSchema);
export default Message;
