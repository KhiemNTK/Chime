import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;
export const scheduledFailureReasons = [
  'conversation-unavailable',
  'reply-unavailable',
  'delivery-failed',
] as const;
export type ScheduledFailureReason = (typeof scheduledFailureReasons)[number];

const scheduledMessageSchema = new mongoose.Schema(
  {
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    senderId: { type: ObjectId, ref: 'User', required: true },
    clientRequestId: { type: String, required: true, immutable: true },
    contentFingerprint: { type: String, required: true, select: false },
    content: String,
    replyToId: ObjectId,
    sendAt: { type: Date, required: true, immutable: true },
    availableAt: { type: Date },
    status: {
      type: String,
      enum: ['pending', 'sent', 'cancelled', 'failed'],
      default: 'pending',
      required: true,
    },
    attempts: { type: Number, default: 0, required: true },
    completedAt: Date,
    messageId: { type: ObjectId, ref: 'Message' },
    failureReason: { type: String, enum: scheduledFailureReasons },
  },
  { timestamps: true },
);

scheduledMessageSchema.index(
  { conversationId: 1, senderId: 1, clientRequestId: 1 },
  { unique: true },
);
scheduledMessageSchema.index(
  { availableAt: 1, _id: 1 },
  { name: 'scheduled_due', partialFilterExpression: { status: 'pending' } },
);
scheduledMessageSchema.index(
  { conversationId: 1, senderId: 1, sendAt: 1, _id: 1 },
  { name: 'scheduled_pending_by_conversation', partialFilterExpression: { status: 'pending' } },
);
scheduledMessageSchema.index(
  { conversationId: 1, senderId: 1, completedAt: -1, _id: -1 },
  {
    name: 'scheduled_history_by_conversation',
    partialFilterExpression: { completedAt: { $exists: true } },
  },
);
scheduledMessageSchema.index({ completedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

const ScheduledMessage = mongoose.model('ScheduledMessage', scheduledMessageSchema);
export type ScheduledMessageRecord = mongoose.InferSchemaType<typeof scheduledMessageSchema> & {
  _id: mongoose.Types.ObjectId;
};
export type ScheduledMessageDocument = mongoose.HydratedDocument<ScheduledMessageRecord>;
export default ScheduledMessage;
