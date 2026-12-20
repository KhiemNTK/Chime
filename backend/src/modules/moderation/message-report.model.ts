import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;
export const reportReasons = ['harassment', 'spam', 'threat', 'other'];

const schema = new Schema(
  {
    messageId: { type: ObjectId, required: true },
    conversationId: { type: ObjectId, required: true },
    reporterId: { type: ObjectId, required: true, ref: 'User' },
    senderId: { type: ObjectId, required: true, ref: 'User' },
    reason: { type: String, enum: reportReasons, required: true },
    details: { type: String, maxlength: 500 },
    evidence: {
      content: { type: String, maxlength: 2000 },
      hadAttachment: { type: Boolean, required: true },
      revision: { type: Number, required: true },
    },
    status: {
      type: String,
      enum: ['open', 'resolved', 'dismissed'],
      required: true,
      default: 'open',
    },
    decision: {
      action: { type: String, enum: ['remove', 'dismiss'] },
      actorId: { type: ObjectId, ref: 'User' },
      note: { type: String, maxlength: 500 },
      decidedAt: { type: Date },
    },
  },
  { timestamps: { updatedAt: false } },
);

schema.index({ messageId: 1, reporterId: 1 }, { unique: true });
schema.index({ status: 1, _id: -1 });

export default mongoose.model('MessageReport', schema);
