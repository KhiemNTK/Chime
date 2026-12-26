import { assertAllowed, conversationSubject } from '#app/modules/authorization/ability';
import { callKey, startSchema, signalSchema } from '#app/modules/voice/dto/voice-signaling.dto';
import type { ChimeServer, ChimeSocket, VoiceAction } from '#app/types/realtime';
import type { configureVoiceIce } from '#app/modules/voice/voice-ice';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import type { z } from 'zod';
import Conversation from '#app/modules/conversations/conversation.model';
import VoiceCall from '#app/modules/voice/voice-call.model';
import { HttpError } from '#app/shared/http-error';
import { requireDirectFriendship } from '#app/modules/conversations/direct-conversation.service';
import { userRoom } from '#app/socket/conversationRooms';
import { expireVoiceCalls, finishVoiceCall } from '#app/modules/voice/call-history.service';

const ringMs = 30_000;
const leaseMs = 60_000;
const active = (now = new Date()) => ({
  active: true,
  nextDeadline: { $gt: now },
});

type VoiceReply = {
  data?:
    | { offline: true }
    | { iceServers: ReturnType<ReturnType<typeof configureVoiceIce>>; ringMs?: number };
  afterAck?: () => void;
};

export const registerVoiceCalls = (
  io: ChimeServer,
  socket: ChimeSocket,
  iceFor: ReturnType<typeof configureVoiceIce>,
  isVoicePeerOnline: (userId: string) => Promise<boolean>,
) => {
  const userId = socket.data.userId;
  const ownSocket = { $or: [{ callerSocket: socket.id }, { calleeSocket: socket.id }] };
  let nextStart = 0;
  let signalWindow = 0;
  let signalCount = 0;

  const handle = <T>(
    event: VoiceAction,
    schema: z.ZodType<T>,
    run: (value: T) => Promise<VoiceReply>,
  ) => {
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
          console.error(
            'Voice call operation failed',
            event,
            error instanceof Error ? error.name : 'UnknownError',
          );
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
    if (conversation) assertAllowed({ id: userId }, 'read', conversationSubject(conversation));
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
      if (isDuplicateKey(error)) throw new HttpError(409, 'One of you is already in a call');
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
          callerName: socket.data.displayName,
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
        if (call.callerSocket) io.to(call.callerSocket).emit('voice:accepted', { callId });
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

  const selected = (callId: string) => ({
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
      await requireDirectFriendship(call.users[0], call.users[1]);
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
    const destination = isCaller ? call.calleeSocket : call.callerSocket;
    if (!destination) throw new HttpError(409, 'This call is no longer available');
    io.to(destination).emit('voice:signal', {
      callId,
      signal,
    });
    return {};
  });

  socket.on('disconnect', () => {
    void finishVoiceCall(io, ownSocket, 'disconnected').catch((error) =>
      console.error(
        'Voice call disconnect cleanup failed',
        error instanceof Error ? error.name : 'UnknownError',
      ),
    );
  });
};
