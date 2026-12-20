import mongoose from 'mongoose';

const voiceCallSchema = new mongoose.Schema(
  {
    callId: { type: String, required: true, unique: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, required: true },
    users: [{ type: mongoose.Schema.Types.ObjectId, required: true }],
    active: { type: Boolean, required: true },
    callerSocket: String,
    calleeSocket: String,
    callerUntil: Date,
    calleeUntil: Date,
    nextDeadline: Date,
    startedAt: { type: Date, required: true },
    acceptedAt: Date,
    connectedAt: Date,
    endedAt: Date,
    outcome: { type: String, enum: ['completed', 'missed', 'declined', 'cancelled', 'failed'] },
    endReason: String,
    seenAt: Date,
    purgeAt: { type: Date, expires: 0 },
  },
  { versionKey: false, collection: 'voicecallrecords' },
);

const active = { partialFilterExpression: { active: true } };
voiceCallSchema.index({ users: 1 }, { ...active, unique: true });
voiceCallSchema.index({ callerSocket: 1 }, active);
voiceCallSchema.index({ calleeSocket: 1 }, active);
voiceCallSchema.index({ nextDeadline: 1 }, active);
voiceCallSchema.index(
  { conversationId: 1, endedAt: -1, _id: -1 },
  { partialFilterExpression: { active: false } },
);

export default mongoose.model('VoiceCall', voiceCallSchema);
