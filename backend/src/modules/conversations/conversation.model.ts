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

const requiredString = {
  type: String,
  required: true as const,
};

const participantSchema = new Schema(
  {
    userId: requiredUserRef,
    pushMuted: { type: Boolean },
    lastReadSequence: { type: Number },
    joinedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    _id: false, // don't create _id for participant
  },
);

const groupSchema = new Schema(
  {
    name: { ...requiredString, trim: true },
    createdBy: userRef,
    ownerId: userRef,
    revision: { type: Number, default: 0 },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    _id: false,
  },
);

const lastMessageSchema = new Schema(
  {
    _id: { type: String },
    revision: { type: Number },
    content: requiredString,
    senderId: userRef,
    createdAt: {
      type: Date,
      default: null,
    },
  },
  {
    _id: false,
  },
);

const channelSchema = new Schema(
  {
    groupId: { type: ObjectId, ref: 'Conversation', required: true },
    visibility: { type: String, enum: ['group', 'private'], required: true },
    nameKey: { type: String, required: true },
  },
  { _id: false },
);

const conversationSchema = new Schema(
  {
    type: {
      type: String,
      enum: ['direct', 'group'],
      required: true as const,
    },
    directPairKey: { type: String, select: false },
    participants: {
      type: [participantSchema],
      required: true as const,
    },
    group: {
      type: groupSchema,
    },
    channel: { type: channelSchema },
    channelVersion: { type: Number, select: false },
    lastMessageAt: {
      type: Date,
      default: null,
    },
    messageSequence: { type: Number },
    messageMutationVersion: { type: Number, select: false },
    receiptVersion: { type: Number, select: false },
    syncVersion: { type: Number, select: false },
    seenBy: [userRef],
    lastMessage: {
      type: lastMessageSchema,
      default: null,
    },
    unreadCounts: {
      type: Map,
      of: Number,
      default: {},
    },
  },
  {
    timestamps: true,
  },
);

conversationSchema.index({ 'participants.userId': 1, lastMessageAt: -1, _id: -1 });
conversationSchema.index(
  { directPairKey: 1 },
  { unique: true, partialFilterExpression: { type: 'direct', directPairKey: { $exists: true } } },
);
conversationSchema.index(
  { 'channel.groupId': 1, 'channel.nameKey': 1 },
  { unique: true, partialFilterExpression: { 'channel.groupId': { $exists: true } } },
);

const Conversation = mongoose.model('Conversation', conversationSchema);
export default Conversation;
