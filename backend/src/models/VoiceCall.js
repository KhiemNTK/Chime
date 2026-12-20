import mongoose from 'mongoose';

const voiceCallSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, required: true },
    users: [{ type: mongoose.Schema.Types.ObjectId, required: true }],
    callerSocket: { type: String, required: true, index: true },
    calleeSocket: { type: String, index: true },
    callerUntil: { type: Date, required: true, expires: 0 },
    calleeUntil: { type: Date, required: true, expires: 0 },
  },
  { versionKey: false },
);

// A unique multikey index reserves both participants in a single insert.
voiceCallSchema.index({ users: 1 }, { unique: true });

export default mongoose.model('VoiceCall', voiceCallSchema);
