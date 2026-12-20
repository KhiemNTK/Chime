import mongoose from 'mongoose';

const outcomes = ['completed', 'missed', 'declined', 'cancelled', 'failed'] as const;
const endReasons = [
  'ended',
  'disconnected',
  'timeout',
  'offline',
  'declined',
  'unavailable',
] as const;
export type CallOutcome = (typeof outcomes)[number];
export type CallEndReason = (typeof endReasons)[number];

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
    outcome: { type: String, enum: outcomes },
    endReason: { type: String, enum: endReasons },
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
