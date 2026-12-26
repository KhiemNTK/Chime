import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;

const userRef = {
  type: ObjectId,
  ref: 'User',
};

const requiredUserRef = {
  ...userRef,
  required: true as const,
};

const friendSchema = new Schema(
  {
    userA: requiredUserRef,
    userB: requiredUserRef,
    requester: requiredUserRef,
    acceptedRequestId: { type: ObjectId, index: { sparse: true }, select: false },
    blockedBy: userRef,
    messageDeliveryVersion: { type: Number, select: false },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'blocked'],
      default: 'pending',
    },
  },
  {
    timestamps: true,
  },
);

friendSchema.pre('save', function () {
  if (this.isModified('userA') || this.isModified('userB')) {
    const a = this.userA.toString();
    const b = this.userB.toString();
    if (a > b) {
      [this.userA, this.userB] = [this.userB, this.userA];
    }
  }
});

friendSchema.index({ userA: 1, userB: 1 }, { unique: true });
friendSchema.index({ userA: 1, status: 1 });
friendSchema.index({ userB: 1, status: 1 });

const Friend = mongoose.model('Friend', friendSchema);
export default Friend;
