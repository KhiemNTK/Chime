export const userRoom = (userId) => `user:${userId}`;

export const emitToConversationParticipants = (io, conversation, event, payload) => {
  const rooms = conversation.participants.flatMap(({ userId }) =>
    userId ? [userRoom(userId._id ?? userId)] : [],
  );
  if (rooms.length === 0) return;

  io.to(rooms).emit(event, payload);
};
