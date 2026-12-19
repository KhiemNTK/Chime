import { Server } from 'socket.io';
import http from 'http';
import express from 'express';
import { socketAuthMiddleware } from '../middlewares/socketMiddleware.js';
import Conversation from '../models/Conversation.js';
import { getUserConversationsForSocketIOService } from '../services/conversation.service.js';
import { objectIdSchema } from '../validations/conversation.validation.js';
import { userRoom } from './conversationRooms.js';

const app = express();

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL,
    credentials: true,
  },
});

io.use(socketAuthMiddleware);

const onlineUsers = new Map();

io.on('connection', async (socket) => {
  const user = socket.user;
  const userId = user._id.toString();
  await socket.join(userRoom(userId));
  if (!socket.connected) return;
  const connections = onlineUsers.get(userId) ?? new Set();
  connections.add(socket.id);
  onlineUsers.set(userId, connections);

  socket.on('disconnect', () => {
    connections.delete(socket.id);
    if (connections.size === 0) onlineUsers.delete(userId);
    io.emit('online-users', Array.from(onlineUsers.keys()));
  });

  socket.on('join-conversation', async (conversationId) => {
    if (!objectIdSchema.safeParse(conversationId).success || socket.rooms.has(conversationId))
      return;

    try {
      const isParticipant = await Conversation.exists({
        _id: conversationId,
        'participants.userId': user._id,
      });
      if (isParticipant && socket.connected) await socket.join(conversationId);
    } catch (error) {
      console.error('Error joining conversation', error);
    }
  });

  io.emit('online-users', Array.from(onlineUsers.keys()));
  const conversationIds = await getUserConversationsForSocketIOService(user._id);
  if (socket.connected) await socket.join(conversationIds);
});

export { io, app, server };
