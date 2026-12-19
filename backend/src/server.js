import 'dotenv/config';
import express from 'express';
import { connectDB } from './libs/db.js';
import authRoute from './routes/authRoute.js';
import cookieParser from 'cookie-parser';
import userRoute from './routes/userRoute.js';
import friendRoute from './routes/friendRoute.js';
import messageRoute from './routes/messageRoute.js';
import conversationRoute from './routes/conversationRoute.js';
import { protectedRoute } from './middlewares/authMiddleware.js';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import fs from 'fs';
import { app, server } from './socket/index.js';
import { globalErrorHandler } from './middlewares/errorHandler.js';
import Conversation from './models/Conversation.js';
import Friend from './models/Friend.js';
import FriendRequest from './models/FriendRequest.js';
import Session from './models/Session.js';
import { migrateLegacyRefreshTokens } from './services/session.service.js';

//const app = express();
const PORT = process.env.PORT || 5001;
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
}
if (proxyHops > 0) app.set('trust proxy', proxyHops);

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
const swaggerDocument = JSON.parse(fs.readFileSync('./src/swagger.json', 'utf8'));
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

// Database connection
connectDB()
  .then(() =>
    Promise.all(
      [Conversation, Friend, FriendRequest, Session].map((model) => model.createIndexes()),
    ),
  )
  .then(migrateLegacyRefreshTokens)
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error('Backend startup failed:', error.message);
    process.exit(1);
  });
