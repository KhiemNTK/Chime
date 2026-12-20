import Message from '#app/models/Message';
import Conversation from '#app/models/Conversation';
import MessageOutbox from '#app/models/MessageOutbox';

export const normalizeUnreadCounts = (counts) =>
  counts instanceof Map ? Object.fromEntries(counts) : (counts ?? {});

export const formatLastMessage = (lastMessage) => {
  if (!lastMessage?._id) return null;

  const { _id, content, createdAt, senderId } = lastMessage;
  return {
    _id: _id.toString(),
    content,
    createdAt,
    sender: {
      _id: senderId?._id?.toString() ?? senderId?.toString() ?? '',
      displayName: senderId?.displayName ?? '',
      avatarUrl: senderId?.avatarUrl ?? null,
    },
  };
};

export const updateConversationAfterCreateMessage = (message, senderId, participantIds) => {
  const update = {
    $set: {
      lastMessageAt: message.createdAt,
      lastMessage: {
        _id: message._id,
        content: message.content || message.attachment?.name,
        senderId,
        createdAt: message.createdAt,
      },
      seenBy: [senderId],
    },
    $inc: { messageSequence: 1 },
  };

  if (participantIds && Array.isArray(participantIds)) {
    participantIds.forEach((userId) => {
      const memberId = userId.toString();
      if (memberId !== senderId.toString()) {
        update.$inc[`unreadCounts.${memberId}`] = 1;
      }
    });
  }

  return update;
};

// Utility to sort user IDs
export const getSortedIds = (id1, id2) => (id1 > id2 ? [id2, id1] : [id1, id2]);

// Utility to process message creation
export const processMessageCreation = async (
  conversation,
  senderId,
  content,
  session,
  clientMessageId,
  attachment,
) => {
  const message = new Message({
    conversationId: conversation._id,
    senderId,
    content,
    clientMessageId,
    attachment,
    createdAt: new Date(Math.max(Date.now(), conversation.lastMessageAt?.getTime() ?? 0)),
  });
  const participantIds = conversation.participants.map((p) => p.userId);
  const updateData = updateConversationAfterCreateMessage(message, senderId, participantIds);

  const updatedConversation = await Conversation.findOneAndUpdate(
    { _id: conversation._id },
    updateData,
    { new: true, session },
  );

  message.sequence = updatedConversation.messageSequence;
  await message.save({ session });
  await new MessageOutbox({
    _id: message._id,
    conversationId: conversation._id,
    recipients: participantIds,
  }).save({ session });
  return { message, created: true };
};
export const buildNewMessageEvent = (conversation, message) => ({
  message: {
    ...message,
    _id: message._id.toString(),
    conversationId: message.conversationId.toString(),
    senderId: message.senderId.toString(),
  },
  conversation: {
    _id: conversation._id.toString(),
    lastMessage: formatLastMessage(conversation.lastMessage),
    lastMessageAt: conversation.lastMessageAt,
    messageSequence: conversation.messageSequence,
    seenBy: conversation.seenBy.map(String),
  },
  unreadCounts: normalizeUnreadCounts(conversation.unreadCounts),
});
