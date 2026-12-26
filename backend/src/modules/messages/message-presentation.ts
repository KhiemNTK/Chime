import type { ClientSession } from 'mongoose';
import type {
  AttachmentUploadRecord,
  ConversationRecord,
  EntityId,
  LeanConversation,
  MessageDocument,
  MessageRecord,
  PublicUser,
} from '#app/types/database';
import { createHash } from 'node:crypto';
import Message from '#app/modules/messages/message.model';
import Conversation from '#app/modules/conversations/conversation.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import { recordConversationChange } from '#app/modules/sync/conversation-change.service';

type LastMessage = Omit<NonNullable<ConversationRecord['lastMessage']>, 'senderId'> & {
  senderId?: EntityId | PublicUser | null;
};
type ReplyPreview = Pick<MessageRecord, '_id' | 'senderId' | 'deletedAt' | 'revision'> & {
  preview: string;
};

export const normalizeUnreadCounts = (
  counts?: ReadonlyMap<string, number> | Record<string, number> | null,
): Record<string, number> =>
  counts instanceof Map
    ? Object.fromEntries(counts)
    : ((counts as Record<string, number> | undefined | null) ?? {});

export const messagePreview = (
  message: Pick<MessageRecord, 'deletedAt' | 'content' | 'attachment' | 'sharedPostId'>,
) =>
  message.deletedAt
    ? 'Message deleted'
    : message.content || message.attachment?.name || (message.sharedPostId ? 'Shared a post' : '');

export const publicMessage = (message: MessageDocument) => {
  const { sendFingerprint, deletedAttachmentId, ...data } = message.toObject();
  return data;
};

export const messageSendFingerprint = (
  content?: string | null,
  attachmentId?: EntityId | null,
  replyToId?: EntityId | null,
  sharedPostId?: EntityId | null,
) =>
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

export const withReplyPreviews = async <
  T extends Pick<MessageRecord, 'deletedAt' | 'replyToId' | 'conversationId'>,
>(
  messages: T[],
  session?: ClientSession,
): Promise<(T & { replyTo?: ReplyPreview })[]> => {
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

export const formatLastMessage = (lastMessage?: LastMessage | null) => {
  if (!lastMessage?._id) return null;

  const { _id, content, createdAt, senderId, revision } = lastMessage;
  return {
    _id: _id.toString(),
    content,
    createdAt,
    revision,
    sender: {
      _id: senderId && typeof senderId === 'object' ? String(senderId._id) : (senderId ?? ''),
      displayName:
        senderId && typeof senderId === 'object' && 'displayName' in senderId
          ? (senderId.displayName ?? '')
          : '',
      avatarUrl:
        senderId && typeof senderId === 'object' && 'avatarUrl' in senderId
          ? (senderId.avatarUrl ?? null)
          : null,
    },
  };
};

export const updateConversationAfterCreateMessage = (
  message: MessageRecord,
  senderId: EntityId,
  participantIds?: EntityId[],
) => {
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
    $inc: { messageSequence: 1 } as Record<string, number>,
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

// Utility to process message creation
export const processMessageCreation = async (
  conversation: ConversationRecord,
  senderId: EntityId,
  content: string,
  session: ClientSession,
  clientMessageId?: string,
  attachment?: Pick<AttachmentUploadRecord, '_id' | 'name' | 'contentType' | 'size'>,
  replyToId?: EntityId,
  sharedPostId?: EntityId,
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

  if (!updatedConversation) throw new Error('Conversation disappeared during message send');
  message.sequence = updatedConversation.messageSequence;
  await message.save({ session });
  await recordConversationChange(conversation._id, 'created', session, [message._id]);
  await new MessageOutbox({
    _id: message._id,
    conversationId: conversation._id,
    recipients: participantIds,
  }).save({ session });
  return { message, created: true };
};
export const buildNewMessageEvent = (
  conversation: LeanConversation,
  message: Omit<MessageRecord, 'sendFingerprint' | 'deletedAttachmentId'> & {
    replyTo?: ReplyPreview;
  },
) => ({
  message: {
    ...message,
    _id: message._id.toString(),
    conversationId: message.conversationId.toString(),
    senderId: message.senderId.toString(),
  },
  conversation: {
    _id: conversation._id.toString(),
    ...(conversation.channel && { channelGroupId: String(conversation.channel.groupId) }),
    lastMessage: formatLastMessage(conversation.lastMessage),
    lastMessageAt: conversation.lastMessageAt,
    messageSequence: conversation.messageSequence,
    seenBy: conversation.seenBy.map(String),
  },
  unreadCounts: normalizeUnreadCounts(conversation.unreadCounts),
});
