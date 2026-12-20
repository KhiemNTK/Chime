import type { ChimeServer } from '#app/types/realtime';
import { Server } from 'socket.io';
import http from 'node:http';
import express from 'express';
import { socketAuthMiddleware } from '#app/modules/auth/socket-auth.middleware';
import { userRoom } from '#app/socket/conversationRooms';
import { registerVoiceCalls } from '#app/modules/voice/voice-signaling';
import { configureVoiceIce } from '#app/modules/voice/voice-ice';

const app = express();
const server = http.createServer(app);
const io: ChimeServer = new Server(server, {
  cors: { origin: process.env.CLIENT_URL, credentials: true },
});

io.use(socketAuthMiddleware);
const voiceIce = configureVoiceIce();

const onlineUsers = new Map<string, number>();
let sharedOnline = new Set<string>();
let presenceRequest: Promise<void> | undefined;

io.on('chime:presence', (acknowledge) => acknowledge([...onlineUsers.keys()]));
io.on('chime:voice-online', (userId, acknowledge) => acknowledge(onlineUsers.has(userId)));

const isVoicePeerOnline = async (userId: string) =>
  onlineUsers.has(userId) ||
  (await io.serverSideEmitWithAck('chime:voice-online', userId)).some(Boolean);

const syncPresence = () => {
  if (presenceRequest || !onlineUsers.size) return;
  presenceRequest = io
    .serverSideEmitWithAck('chime:presence')
    .then((responses) => {
      const latest = new Set([...onlineUsers.keys(), ...responses.flat()]);
      sharedOnline = latest;
      io.local.emit('online-users', [...latest]);
    })
    .catch(() => {
      // Retain the last known snapshot during a peer outage and retry on the next interval.
    })
    .finally(() => {
      presenceRequest = undefined;
    });
};

export const startPresenceSync = () => {
  const interval = setInterval(syncPresence, 15_000);
  return () => clearInterval(interval);
};

io.on('connection', async (socket) => {
  const { userId } = socket.data;
  await socket.join(userRoom(userId));
  if (!socket.connected) return;

  const connections = onlineUsers.get(userId) ?? 0;
  onlineUsers.set(userId, connections + 1);
  registerVoiceCalls(io, socket, voiceIce, isVoicePeerOnline);

  socket.on('disconnect', () => {
    const remaining = (onlineUsers.get(userId) ?? 1) - 1;
    if (remaining > 0) {
      onlineUsers.set(userId, remaining);
    } else {
      onlineUsers.delete(userId);
      syncPresence();
    }
  });

  socket.emit('online-users', [...new Set([...sharedOnline, ...onlineUsers.keys()])]);
  if (connections === 0) socket.broadcast.emit('presence-changed', { userId, online: true });
  socket.emit('chat-ready');
  syncPresence();
});

export { io, app, server };
