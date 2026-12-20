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
    sendFingerprint: { type: String, select: false },
    sequence: { type: Number },
    replyToId: { type: ObjectId },
    sharedPostId: { type: ObjectId },
    revision: { type: Number },
    editedAt: { type: Date },
    deletedAt: { type: Date },
    deletedAttachmentId: { type: ObjectId, select: false },
    content: {
      type: String,
      required(this: { attachment?: unknown; sharedPostId?: unknown; deletedAt?: unknown }) {
        return !this.attachment && !this.sharedPostId && !this.deletedAt;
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
  { deletedAt: 1 },
  {
    name: 'deleted_attachments',
    partialFilterExpression: { deletedAttachmentId: { $exists: true } },
  },
);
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
