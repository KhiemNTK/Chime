import mongoose from 'mongoose';

const { Schema } = mongoose;
const deliverySchema = new Schema({
  messageId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: ['missed-call'] },
  subscriptionId: { type: Schema.Types.ObjectId, required: true },
  mention: { type: Boolean, required: true },
  availableAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  attempts: { type: Number, default: 0 },
  lease: { type: String },
});

deliverySchema.index({ messageId: 1, subscriptionId: 1 }, { unique: true });
deliverySchema.index({ availableAt: 1, _id: 1 });

export default mongoose.model('PushDelivery', deliverySchema);
