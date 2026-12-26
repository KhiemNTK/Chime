import { io } from '#app/socket/index';
import { userRoom } from '#app/socket/conversationRooms';

export const notifyScheduledMessagesChanged = (senderId: string, conversationId: string) =>
  io.to(userRoom(senderId)).emit('scheduled-messages-changed', { conversationId });
