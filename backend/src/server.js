import 'dotenv/config';
import express from 'express';
import { once } from 'node:events';
import { checkDatabase, closeDatabase, connectDB } from './libs/db.js';
import { configureLifecycle } from './libs/lifecycle.js';
import authRoute from './routes/authRoute.js';
import cookieParser from 'cookie-parser';
import userRoute from './routes/userRoute.js';
import friendRoute from './routes/friendRoute.js';
import messageRoute from './routes/messageRoute.js';
import conversationRoute from './routes/conversationRoute.js';
import { protectedRoute } from './middlewares/authMiddleware.js';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'node:fs';
import { app, io, server } from './socket/index.js';
import { globalErrorHandler } from './middlewares/errorHandler.js';
import Conversation from './models/Conversation.js';
import Friend from './models/Friend.js';
import FriendRequest from './models/FriendRequest.js';
import Message from './models/Message.js';
import Session from './models/Session.js';
import { migrateLegacyRefreshTokens } from './services/session.service.js';

const PORT = Number(process.env.PORT ?? 5001);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('Invalid PORT');
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
}
if (proxyHops > 0) app.set('trust proxy', proxyHops);
const lifecycle = configureLifecycle({ app, io, checkDatabase, closeDatabase });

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
    [Conversation, Friend, FriendRequest, Message, Session].map((model) => model.createIndexes()),
  );
  await migrateLegacyRefreshTokens();
  if (lifecycle.stopping) return;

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
