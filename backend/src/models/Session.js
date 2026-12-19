import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Kept under the existing indexed field name for upgrades. It stores a digest.
    refreshToken: { type: String, required: true, unique: true, select: false },
    expiresAt: { type: Date, required: true },
  },
  {
    timestamps: true,
  },
);

//automatic delete when expired
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('Session', sessionSchema);
