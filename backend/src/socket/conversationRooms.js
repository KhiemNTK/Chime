export const userRoom = (userId) => `user:${userId}`;

export const emitToConversationParticipants = (io, conversation, event, payload) => {
  const rooms = conversation.participants.flatMap(({ userId }) =>
    userId ? [userRoom(userId._id ?? userId)] : [],
  );
  if (rooms.length === 0) return;

  const participants = io.to(rooms);
  participants.socketsJoin(conversation._id.toString());
  participants.emit(event, payload);
};
