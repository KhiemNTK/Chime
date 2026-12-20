import mongoose from 'mongoose';
import Session from '#app/models/Session';
import PushSubscription from '#app/models/PushSubscription';
import Conversation from '#app/models/Conversation';
import { HttpError } from '#app/services/auth.service';
import { hashRefreshToken, isRefreshToken } from '#app/services/session.service';
import { pushConfig } from '#app/libs/webPush';

const currentSession = (userId, token) =>
  isRefreshToken(token)
    ? Session.findOne({
        userId,
        refreshToken: hashRefreshToken(token),
        expiresAt: { $gt: new Date() },
      }).lean()
    : null;

export const getPushStatus = async (userId, token) => {
  const config = pushConfig();
  if (!config) return { enabled: false, registered: false };
  const session = await currentSession(userId, token);
  const registered = !!(
    session &&
    (await PushSubscription.exists({ _id: session._id, userId, expiresAt: { $gt: new Date() } }))
  );
  return { enabled: true, registered, publicKey: config.publicKey };
};

export const subscribePush = async (userId, token, { endpoint, keys, expirationTime }) => {
  if (!pushConfig()) throw new HttpError(503, 'Browser notifications are unavailable');
  const authSession = await currentSession(userId, token);
  if (!authSession) throw new HttpError(401, 'Sign in again to enable browser notifications');
  const expiresAt = new Date(Math.min(authSession.expiresAt.getTime(), expirationTime ?? Infinity));
  if (expiresAt <= new Date()) throw new HttpError(400, 'The browser subscription has expired');

  await mongoose.connection.transaction(async (session) => {
    await PushSubscription.deleteOne({ endpoint, _id: { $ne: authSession._id } }, { session });
    await PushSubscription.updateOne(
      { _id: authSession._id },
      {
        $set: { userId, endpoint, keys, expiresAt },
      },
      { upsert: true, session },
    );
  });
};

export const unsubscribePush = async (userId, token) => {
  const session = await currentSession(userId, token);
  if (session) await PushSubscription.deleteOne({ _id: session._id, userId });
};

export const getConversationMute = async (conversationId, userId) => {
  const conversation = await Conversation.findOne({
    _id: conversationId,
    'participants.userId': userId,
  })
    .select('participants.$')
    .lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found');
  return { muted: conversation.participants[0].pushMuted === true };
};

export const setConversationMute = async (conversationId, userId, muted) => {
  const result = await Conversation.updateOne(
    { _id: conversationId, 'participants.userId': userId },
    { $set: { 'participants.$.pushMuted': muted } },
    { timestamps: false },
  );
  if (!result.matchedCount) throw new HttpError(404, 'Conversation not found');
  return { muted };
};
