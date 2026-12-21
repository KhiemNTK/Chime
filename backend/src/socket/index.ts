import type { ChimeServer } from '#app/types/realtime';
import { Server } from 'socket.io';
import http from 'node:http';
import express from 'express';
import { socketAuthMiddleware } from '#app/modules/auth/socket-auth.middleware';
import { userRoom } from '#app/socket/conversationRooms';
import { registerVoiceCalls } from '#app/modules/voice/voice-signaling';
import { configureVoiceIce } from '#app/modules/voice/voice-ice';
import Session from '#app/modules/auth/session.model';
import { activeSession } from '#app/modules/auth/session.service';

const app = express();
const server = http.createServer(app);
const io: ChimeServer = new Server(server, {
  cors: { origin: process.env.CLIENT_URL, credentials: true },
});

io.use(socketAuthMiddleware);
const voiceIce = configureVoiceIce();
const sessionRoomPrefix = 'session:';
const sessionRoom = (id: string) => sessionRoomPrefix + id;
export const disconnectSession = (id: string) => io.in(sessionRoom(id)).disconnectSockets(true);

const disconnectInactiveSessions = async () => {
  const rooms = [...io.of('/').adapter.rooms.keys()].filter((room) =>
    room.startsWith(sessionRoomPrefix),
  );
  const batchSize = 500;
  for (let start = 0; start < rooms.length; start += batchSize) {
    const batch = rooms.slice(start, start + batchSize);
    const active = await Session.find({
      _id: { $in: batch.map((room) => room.slice(sessionRoomPrefix.length)) },
      expiresAt: { $gt: new Date() },
    })
      .select('_id')
      .lean();
    const activeRooms = new Set(active.map(({ _id }) => sessionRoom(String(_id))));
    for (const room of batch) {
      if (!activeRooms.has(room)) io.local.in(room).disconnectSockets(true);
    }
  }
};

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

export const startSocketMaintenance = () => {
  let checkingSessions: Promise<void> | undefined;
  const interval = setInterval(() => {
    syncPresence();
    // Reconcile expiry and revocations missed during a cluster transport outage.
    checkingSessions ??= disconnectInactiveSessions()
      .catch((error) => console.error('Socket session reconciliation failed:', error))
      .finally(() => {
        checkingSessions = undefined;
      });
  }, 15_000);
  return async () => {
    clearInterval(interval);
    await checkingSessions;
  };
};

io.on('connection', async (socket) => {
  const { userId, sessionId } = socket.data;
  try {
    // Join before the second check so a revoke racing the handshake can reach this socket.
    await socket.join(sessionRoom(sessionId));
    if (!socket.connected) return;
    if (!(await activeSession(userId, sessionId))) {
      socket.disconnect(true);
      return;
    }
    if (!socket.connected) return;
    await socket.join(userRoom(userId));
  } catch (error) {
    console.error('Socket room initialization failed:', error);
    socket.disconnect(true);
    return;
  }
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
