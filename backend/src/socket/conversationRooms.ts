import type { EntityId, PublicUser } from '#app/types/database';
import type { ChimeServer, ServerEvents } from '#app/types/realtime';
export const userRoom = (userId: EntityId) => `user:${userId}`;

export const emitToConversationParticipants = <E extends keyof ServerEvents>(
  io: ChimeServer,
  conversation: { participants: { userId?: EntityId | PublicUser | null }[] },
  event: E,
  ...args: Parameters<ServerEvents[E]>
) => {
  const rooms = conversation.participants.flatMap(({ userId }) =>
    userId ? [userRoom(typeof userId === 'object' ? userId._id : userId)] : [],
  );
  if (rooms.length === 0) return;

  io.to(rooms).emit(event, ...args);
};
