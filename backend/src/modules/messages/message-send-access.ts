import { assertAllowed, conversationSubject } from '#app/modules/authorization/ability';
import type { ClientSession } from 'mongoose';
import type { EntityId } from '#app/types/database';
import Conversation from '#app/modules/conversations/conversation.model';
import {
  getOrCreateDirectConversation,
  requireDirectFriendship,
} from '#app/modules/conversations/direct-conversation.service';
import Message from '#app/modules/messages/message.model';
import { HttpError } from '#app/shared/http-error';

export const requireMessageConversation = async (
  conversationId: EntityId,
  senderId: EntityId,
  session: ClientSession,
  options: { type?: 'direct' | 'group'; recipientId?: string; lockFriendship?: boolean } = {},
) => {
  const conversation = await Conversation.findOne({
    _id: conversationId,
    'participants.userId': senderId,
    ...(options.type && { type: options.type }),
  })
    .select('+directPairKey')
    .session(session);
  if (!conversation)
    throw new HttpError(404, 'Conversation not found or you are not a participant');
  assertAllowed({ id: senderId }, 'sendMessage', conversationSubject(conversation));
  if (conversation.type === 'group') return conversation;

  const otherParticipant = conversation.participants.find(({ userId }) => !userId.equals(senderId));
  if (conversation.participants.length !== 2 || !otherParticipant)
    throw new HttpError(409, 'Invalid direct conversation');

  const actualRecipientId = String(otherParticipant.userId);
  if (options.recipientId && options.recipientId !== actualRecipientId)
    throw new HttpError(400, 'Recipient does not match the conversation');
  await requireDirectFriendship(senderId, actualRecipientId, session, options.lockFriendship);
  if (!conversation.directPairKey) {
    const canonical = await getOrCreateDirectConversation(senderId, actualRecipientId, session);
    if (!canonical._id.equals(conversation._id))
      throw new HttpError(409, 'This direct conversation has been replaced. Reload conversations.');
  }
  return conversation;
};

export const requireMessageReply = async (
  conversationId: EntityId,
  replyToId: EntityId | null | undefined,
  session: ClientSession,
) => {
  if (!replyToId) return;
  const original = await Message.exists({
    _id: replyToId,
    conversationId,
    deletedAt: null,
  }).session(session);
  if (!original) throw new HttpError(404, 'The original message is unavailable');
};
