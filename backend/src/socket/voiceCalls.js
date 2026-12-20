import { z } from 'zod';
import Conversation from '#app/models/Conversation';
import VoiceCall from '#app/models/VoiceCall';
import { HttpError } from '#app/services/auth.service';
import { requireDirectFriendship } from '#app/services/direct-conversation.service';
import { userRoom } from '#app/socket/conversationRooms';
import { expireVoiceCalls, finishVoiceCall } from '#app/services/voiceCallHistory.service';

const ringMs = 30_000;
const leaseMs = 60_000;
const callId = z.uuid();
const callKey = z.object({ callId });
const startSchema = callKey.extend({ conversationId: z.string().regex(/^[a-f\d]{24}$/i) });
const signalSchema = callKey.extend({
  signal: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('description'),
      description: z.object({
        type: z.enum(['offer', 'answer']),
        sdp: z.string().min(1).max(32_768),
      }),
    }),
    z.object({
      kind: z.literal('candidate'),
      candidate: z.object({
        candidate: z.string().min(1).max(2048),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(32).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      }),
    }),
  ]),
});

const active = (now = new Date()) => ({
  active: true,
  nextDeadline: { $gt: now },
});

export const registerVoiceCalls = (io, socket, iceFor, isVoicePeerOnline) => {
  const userId = socket.data.userId;
  const ownSocket = { $or: [{ callerSocket: socket.id }, { calleeSocket: socket.id }] };
  let nextStart = 0;
  let signalWindow = 0;
  let signalCount = 0;

  const handle = (event, schema, run) => {
    socket.on(`voice:${event}`, async (raw, ack) => {
      if (typeof ack !== 'function') return;
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return ack({ ok: false, message: 'Invalid voice call request' });
      try {
        const { data, afterAck } = await run(parsed.data);
        ack({ ok: true, ...data });
        afterAck?.();
      } catch (error) {
        if (!(error instanceof HttpError))
          console.error('Voice call operation failed', event, error.name);
        ack({
          ok: false,
          message: error instanceof HttpError ? error.message : 'Voice call unavailable',
        });
      }
    });
  };

  handle('start', startSchema, async ({ conversationId, callId }) => {
    const now = Date.now();
    if (now < nextStart) throw new HttpError(429, 'Please wait before starting another call');
    nextStart = now + 1500;

    const conversation = await Conversation.findOne({
      _id: conversationId,
      type: 'direct',
      'participants.userId': userId,
      participants: { $size: 2 },
    })
      .select('participants')
      .lean();
    const recipient = conversation?.participants.find(({ userId: id }) => id.toString() !== userId);
    if (!recipient) throw new HttpError(403, 'Voice calls require a direct conversation');
    const calleeId = recipient.userId.toString();
    await requireDirectFriendship(userId, calleeId);
    const room = userRoom(calleeId);
    // During a cluster presence outage the recipient can still receive the room broadcast.
    const offline = (await isVoicePeerOnline(calleeId).catch(() => null)) === false;
    const users = [userId, calleeId];
    await expireVoiceCalls(io, { users: { $in: users } }, users.length);
    if (!socket.connected) throw new HttpError(409, 'The call connection was lost');
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + ringMs);
    try {
      await VoiceCall.create({
        callId,
        conversationId,
        users,
        active: true,
        startedAt,
        nextDeadline: expiresAt,
        callerSocket: socket.id,
        callerUntil: expiresAt,
        calleeUntil: expiresAt,
      });
    } catch (error) {
      if (error.code === 11000) throw new HttpError(409, 'One of you is already in a call');
      throw error;
    }
    if (offline) {
      await finishVoiceCall(io, { callId, callerSocket: socket.id }, 'offline');
      return { data: { offline: true } };
    }
    if (!socket.connected) {
      await finishVoiceCall(io, { callId, callerSocket: socket.id }, 'disconnected');
      throw new HttpError(409, 'The call connection was lost');
    }

    return {
      data: { ringMs, iceServers: iceFor(userId) },
      afterAck: () =>
        io.to(room).emit('voice:incoming', {
          callId,
          callerName: socket.user.displayName,
          ringMs,
        }),
    };
  });

  handle('accept', callKey, async ({ callId }) => {
    const ringing = { callId, 'users.1': userId, calleeSocket: { $exists: false } };
    const pending = await VoiceCall.findOne({ ...ringing, ...active() }).lean();
    if (!pending) throw new HttpError(409, 'This call is no longer available');
    await requireDirectFriendship(pending.users[0], userId);

    const now = new Date();
    const until = new Date(now.getTime() + leaseMs);
    const call = await VoiceCall.findOneAndUpdate(
      { ...ringing, ...active(now) },
      {
        $set: {
          calleeSocket: socket.id,
          acceptedAt: now,
          callerUntil: until,
          calleeUntil: until,
          nextDeadline: until,
        },
      },
      { new: true },
    ).lean();
    if (!call) throw new HttpError(409, 'This call is no longer available');
    if (!socket.connected) {
      await finishVoiceCall(io, { callId, calleeSocket: socket.id }, 'disconnected');
      throw new HttpError(409, 'The call connection was lost');
    }
    return {
      data: { iceServers: iceFor(userId) },
      afterAck: () => {
        io.to(call.callerSocket).emit('voice:accepted', { callId });
        io.to(userRoom(userId)).except(socket.id).emit('voice:claimed', { callId });
      },
    };
  });

  handle('decline', callKey, async ({ callId }) => {
    const call = await finishVoiceCall(
      io,
      {
        callId,
        'users.1': userId,
        calleeSocket: { $exists: false },
        ...active(),
      },
      'declined',
    );
    if (!call) throw new HttpError(409, 'This call is no longer available');
    return {};
  });

  handle('end', callKey, async ({ callId }) => {
    await finishVoiceCall(io, { callId, ...ownSocket }, 'ended');
    return {};
  });

  const selected = (callId) => ({
    callId,
    calleeSocket: { $exists: true },
    ...ownSocket,
    ...active(),
  });

  handle('heartbeat', callKey, async ({ callId }) => {
    const filter = selected(callId);
    const call = await VoiceCall.findOne(filter).select('callerSocket users').lean();
    if (!call) throw new HttpError(409, 'The call connection was lost');
    try {
      await requireDirectFriendship(...call.users);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      await finishVoiceCall(io, filter, 'unavailable');
      throw error;
    }
    const deadline = call.callerSocket === socket.id ? 'callerUntil' : 'calleeUntil';
    const renewed = await VoiceCall.updateOne({ ...filter, ...active() }, [
      { $set: { [deadline]: { $max: [`$${deadline}`, new Date(Date.now() + leaseMs)] } } },
      { $set: { nextDeadline: { $min: ['$callerUntil', '$calleeUntil'] } } },
    ]);
    if (!renewed.matchedCount) throw new HttpError(409, 'The call connection was lost');
    return {};
  });

  handle('connected', callKey, async ({ callId }) => {
    await VoiceCall.updateOne(
      { ...selected(callId), connectedAt: null },
      { $set: { connectedAt: new Date() } },
    );
    return {};
  });

  handle('signal', signalSchema, async ({ callId, signal }) => {
    const now = Date.now();
    if (now >= signalWindow) {
      signalWindow = now + 1000;
      signalCount = 0;
    }
    if (++signalCount > 120) throw new HttpError(429, 'Too many call signals');
    const call = await VoiceCall.findOne(selected(callId))
      .select('callerSocket calleeSocket')
      .lean();
    if (!call) throw new HttpError(409, 'This call is no longer available');
    const isCaller = call.callerSocket === socket.id;
    if (
      signal.kind === 'description' &&
      signal.description.type !== (isCaller ? 'offer' : 'answer')
    ) {
      throw new HttpError(400, 'Invalid voice call description');
    }
    io.to(isCaller ? call.calleeSocket : call.callerSocket).emit('voice:signal', {
      callId,
      signal,
    });
    return {};
  });

  socket.on('disconnect', () => {
    void finishVoiceCall(io, ownSocket, 'disconnected').catch((error) =>
      console.error('Voice call disconnect cleanup failed', error.name),
    );
  });
};
