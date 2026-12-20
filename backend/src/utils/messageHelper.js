import { createHash } from 'node:crypto';
import Message from '#app/models/Message';
import Conversation from '#app/models/Conversation';
import MessageOutbox from '#app/models/MessageOutbox';

export const normalizeUnreadCounts = (counts) =>
  counts instanceof Map ? Object.fromEntries(counts) : (counts ?? {});

export const messagePreview = (message) =>
  message.deletedAt
    ? 'Message deleted'
    : message.content || message.attachment?.name || (message.sharedPostId ? 'Shared a post' : '');

export const publicMessage = (message) => {
  const { sendFingerprint, deletedAttachmentId, ...data } = message.toObject();
  return data;
};

export const messageSendFingerprint = (content, attachmentId, replyToId, sharedPostId) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        content ?? '',
        String(attachmentId ?? ''),
        String(replyToId ?? ''),
        ...(sharedPostId ? [String(sharedPostId)] : []),
      ]),
    )
    .digest('hex');

export const withReplyPreviews = async (messages, session) => {
  const ids = messages
    .filter(({ deletedAt }) => !deletedAt)
    .flatMap(({ replyToId }) => (replyToId ? [replyToId] : []));
  if (!ids.length) return messages;
  const originals = await Message.find({ _id: { $in: ids } })
    .select('conversationId senderId content attachment.name deletedAt revision sharedPostId')
    .session(session ?? null)
    .lean();
  const byId = new Map(originals.map((message) => [String(message._id), message]));
  return messages.map((message) => {
    const original = !message.deletedAt && byId.get(String(message.replyToId));
    if (!original || !original.conversationId.equals(message.conversationId)) return message;
    return {
      ...message,
      replyTo: {
        _id: original._id,
        senderId: original.senderId,
        preview: messagePreview(original).slice(0, 160),
        deletedAt: original.deletedAt,
        revision: original.revision,
      },
    };
  });
};

export const formatLastMessage = (lastMessage) => {
  if (!lastMessage?._id) return null;

  const { _id, content, createdAt, senderId, revision } = lastMessage;
  return {
    _id: _id.toString(),
    content,
    createdAt,
    revision,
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
        content: messagePreview(message),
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
  replyToId,
  sharedPostId,
) => {
  const message = new Message({
    conversationId: conversation._id,
    senderId,
    content,
    clientMessageId,
    attachment,
    replyToId,
    sharedPostId,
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
