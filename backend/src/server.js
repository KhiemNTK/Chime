import 'dotenv/config';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import mongoose from 'mongoose';

import { checkDatabase, closeDatabase, connectDB } from '#app/libs/db';
import { configureLifecycle } from '#app/libs/lifecycle';
import authRoute from '#app/routes/authRoute';
import userRoute from '#app/routes/userRoute';
import friendRoute from '#app/routes/friendRoute';
import messageRoute from '#app/routes/messageRoute';
import conversationRoute from '#app/routes/conversationRoute';
import notificationRoute from '#app/routes/notificationRoute';
import moderationRoute from '#app/routes/moderationRoute';
import feedRoute from '#app/routes/feedRoute';
import { protectedRoute } from '#app/middlewares/authMiddleware';
import { app, io, server, startPresenceSync } from '#app/socket/index';
import { configureMongoTransport } from '#app/socket/mongoTransport';
import { globalErrorHandler } from '#app/middlewares/errorHandler';
import Conversation from '#app/models/Conversation';
import Friend from '#app/models/Friend';
import FriendRequest from '#app/models/FriendRequest';
import Message from '#app/models/Message';
import Session from '#app/models/Session';
import AttachmentUpload from '#app/models/AttachmentUpload';
import MessageOutbox from '#app/models/MessageOutbox';
import MessageReport from '#app/models/MessageReport';
import Post from '#app/models/Post';
import PostComment from '#app/models/PostComment';
import PushSubscription from '#app/models/PushSubscription';
import PushDelivery from '#app/models/PushDelivery';
import VoiceCall from '#app/models/VoiceCall';
import { startMessageDispatcher } from '#app/services/messageOutbox.service';
import { startPushDispatcher } from '#app/services/pushDelivery.service';
import { startVoiceCallSweep } from '#app/services/voiceCallHistory.service';
import { pushConfig } from '#app/libs/webPush';
import { migrateLegacyRefreshTokens } from '#app/services/session.service';

const PORT = Number(process.env.PORT ?? 5001);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('Invalid PORT');
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
}
if (proxyHops > 0) app.set('trust proxy', proxyHops);
let stopDispatcher;
let stopPresence;
let stopPush;
let stopVoiceSweep;
const lifecycle = configureLifecycle({
  app,
  io,
  checkDatabase,
  closeDatabase: async () => {
    stopPresence?.();
    await Promise.all([stopDispatcher?.(), stopPush?.(), stopVoiceSweep?.()]);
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

const shutdown = (signal) => {
  if (lifecycle.stopping) return;
  console.log(`Stopping backend (${signal})`);
  void lifecycle.shutdown().catch((error) => {
    console.error('Backend shutdown failed:', error.message);
    process.exit(1);
  });
};

for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => shutdown(signal));

async function start() {
  await connectDB();
  await Promise.all(
    [
      AttachmentUpload,
      Conversation,
      Friend,
      FriendRequest,
      Message,
      MessageOutbox,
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
  const socketEvents = await configureMongoTransport(io, mongoose.connection.db);
  if (lifecycle.stopping) return;
  const webPush = pushConfig();
  stopDispatcher = startMessageDispatcher(socketEvents, { enablePush: !!webPush });
  if (webPush) stopPush = startPushDispatcher(io, webPush);
  stopPresence = startPresenceSync();
  stopVoiceSweep = startVoiceCallSweep(io);

  server.listen(PORT);
  await once(server, 'listening');
  lifecycle.markReady();
  console.log(`Server is running on port ${server.address().port}`);
}

void start().catch(async (error) => {
  if (lifecycle.stopping) return;
  console.error('Backend startup failed:', error.message);
  process.exitCode = 1;
  await lifecycle.shutdown().catch(() => process.exit(1));
});
