import mongoose from 'mongoose';

const { Schema } = mongoose;
const schema = new Schema(
  {
    postId: { type: Schema.Types.ObjectId, required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientRequestId: { type: String, required: true, select: false },
    content: { type: String, maxlength: 1000, required: true },
  },
  { timestamps: true },
);

schema.index({ postId: 1, _id: -1 });
schema.index({ postId: 1, authorId: 1, clientRequestId: 1 }, { unique: true });

export default mongoose.model('PostComment', schema);
