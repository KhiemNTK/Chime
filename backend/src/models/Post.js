import mongoose from 'mongoose';

const { Schema } = mongoose;
const schema = new Schema(
  {
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientRequestId: { type: String, required: true, select: false },
    content: { type: String, maxlength: 2000 },
    deletedAt: { type: Date },
  },
  { timestamps: true },
);

schema.index({ authorId: 1, clientRequestId: 1 }, { unique: true });
schema.index({ authorId: 1, _id: -1 }, { partialFilterExpression: { deletedAt: null } });

export default mongoose.model('Post', schema);
