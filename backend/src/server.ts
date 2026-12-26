import 'dotenv/config';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import swaggerUi from 'swagger-ui-express';

import { checkDatabase, closeDatabase, connectDB, database } from '#app/libs/db';
import { configureLifecycle } from '#app/libs/lifecycle';
import authRoute from '#app/modules/auth/auth.routes';
import userRoute from '#app/modules/users/user.routes';
import friendRoute from '#app/modules/friends/friend.routes';
import messageRoute from '#app/modules/messages/message.routes';
import conversationRoute from '#app/modules/conversations/conversation.routes';
import notificationRoute from '#app/modules/notifications/notification.routes';
import moderationRoute from '#app/modules/moderation/moderation.routes';
import feedRoute from '#app/modules/feed/feed.routes';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import { app, io, server, startSocketMaintenance } from '#app/socket/index';
import { configureMongoTransport } from '#app/socket/mongoTransport';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import FriendRequest from '#app/modules/friends/friend-request.model';
import Message from '#app/modules/messages/message.model';
import MessageReceipt from '#app/modules/messages/message-receipt.model';
import ConversationChange from '#app/modules/sync/conversation-change.model';
import Session from '#app/modules/auth/session.model';
import AttachmentUpload from '#app/modules/attachments/attachment-upload.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import ScheduledMessage from '#app/modules/scheduled-messages/scheduled-message.model';
import { notifyScheduledMessagesChanged } from '#app/modules/scheduled-messages/scheduled-message.events';
import { startScheduledMessageWorker } from '#app/modules/scheduled-messages/scheduled-message.worker';
import MessageReport from '#app/modules/moderation/message-report.model';
import Post from '#app/modules/feed/post.model';
import PostComment from '#app/modules/feed/post-comment.model';
import PushSubscription from '#app/modules/notifications/push-subscription.model';
import PushDelivery from '#app/modules/notifications/push-delivery.model';
import VoiceCall from '#app/modules/voice/voice-call.model';
import { startMessageDispatcher } from '#app/modules/messages/message-outbox.service';
import { startPushDispatcher } from '#app/modules/notifications/push-delivery.service';
import { startVoiceCallSweep } from '#app/modules/voice/call-history.service';
import { pushConfig } from '#app/modules/notifications/web-push';
import { migrateLegacyRefreshTokens } from '#app/modules/auth/session.service';

const PORT = Number(process.env.PORT ?? 5001);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('Invalid PORT');
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
}
if (proxyHops > 0) app.set('trust proxy', proxyHops);
let stopDispatcher: ReturnType<typeof startMessageDispatcher> | undefined;
let stopScheduledMessages: ReturnType<typeof startScheduledMessageWorker> | undefined;
let stopSocketMaintenance: ReturnType<typeof startSocketMaintenance> | undefined;
let stopPush: ReturnType<typeof startPushDispatcher> | undefined;
let stopVoiceSweep: ReturnType<typeof startVoiceCallSweep> | undefined;
const lifecycle = configureLifecycle({
  app,
  io,
  checkDatabase,
  closeDatabase: async () => {
    await Promise.all([
      stopDispatcher?.(),
      stopScheduledMessages?.(),
      stopPush?.(),
      stopVoiceSweep?.(),
      stopSocketMaintenance?.(),
    ]);
    await closeDatabase();
  },
});

//middlewares
app.use(express.json());
app.use(cookieParser());
app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

//Swagger
const swaggerDocument = JSON.parse(
  readFileSync(new URL('./swagger.json', import.meta.url), 'utf8'),
);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
//public routes
app.use('/api/auth', authRoute);

//private routes
app.use(protectedRoute);
app.use('/api/users', userRoute);
app.use('/api/friends', friendRoute);
app.use('/api/messages', messageRoute);
app.use('/api/conversations', conversationRoute);
app.use('/api/notifications', notificationRoute);
app.use('/api/moderation', moderationRoute);
app.use('/api/posts', feedRoute);

//Middleware Error Handler
app.use(globalErrorHandler);

const shutdown = (signal: NodeJS.Signals) => {
  if (lifecycle.stopping) return;
  console.log(`Stopping backend (${signal})`);
  void lifecycle.shutdown().catch((error) => {
    console.error('Backend shutdown failed:', error.message);
    process.exit(1);
  });
};

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => shutdown(signal));

async function start() {
  await connectDB();
  await Promise.all(
    [
      AttachmentUpload,
      Conversation,
      Friend,
      FriendRequest,
      Message,
      MessageReceipt,
      ConversationChange,
      MessageOutbox,
      ScheduledMessage,
      MessageReport,
      Post,
      PostComment,
      PushSubscription,
      PushDelivery,
      Session,
      VoiceCall,
    ].map((model) => model.createIndexes()),
  );
  await migrateLegacyRefreshTokens();
  const socketEvents = await configureMongoTransport(io, database());
  if (lifecycle.stopping) return;
  const webPush = pushConfig();
  stopDispatcher = startMessageDispatcher(socketEvents, { enablePush: !!webPush });
  stopScheduledMessages = startScheduledMessageWorker(notifyScheduledMessagesChanged);
  if (webPush) stopPush = startPushDispatcher(io, webPush);
  stopSocketMaintenance = startSocketMaintenance();
  stopVoiceSweep = startVoiceCallSweep(io);

  server.listen(PORT);
  await once(server, 'listening');
  lifecycle.markReady();
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unexpected HTTP listen address');
  console.log(`Server is running on port ${address.port}`);
}

void start().catch(async (error) => {
  if (lifecycle.stopping) return;
  console.error('Backend startup failed:', error.message);
  process.exitCode = 1;
  await lifecycle.shutdown().catch(() => process.exit(1));
});
