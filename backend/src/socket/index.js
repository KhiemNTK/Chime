import { Server } from 'socket.io';
import http from 'node:http';
import express from 'express';
import { socketAuthMiddleware } from '#app/middlewares/socketMiddleware';
import { userRoom } from '#app/socket/conversationRooms';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_URL, credentials: true },
});

io.use(socketAuthMiddleware);

const onlineUsers = new Map();

io.on('connection', async (socket) => {
  const userId = socket.user._id.toString();
  await socket.join(userRoom(userId));
  if (!socket.connected) return;

  const connections = onlineUsers.get(userId) ?? 0;
  onlineUsers.set(userId, connections + 1);

  socket.on('disconnect', () => {
    const remaining = onlineUsers.get(userId) - 1;
    if (remaining > 0) {
      onlineUsers.set(userId, remaining);
    } else {
      onlineUsers.delete(userId);
      io.emit('presence-changed', { userId, online: false });
    }
  });

  socket.emit('online-users', Array.from(onlineUsers.keys()));
  if (connections === 0) socket.broadcast.emit('presence-changed', { userId, online: true });
});

export { io, app, server };
