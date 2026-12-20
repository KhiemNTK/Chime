import mongoose from 'mongoose';

const { Schema } = mongoose;
const subscriptionSchema = new Schema(
  {
    // Bind the device to a refresh session so sign-out disables delivery on this browser.
    _id: { type: Schema.Types.ObjectId, required: true },
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

export default mongoose.model('PushSubscription', subscriptionSchema);
