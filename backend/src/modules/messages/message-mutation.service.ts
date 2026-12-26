import { assertAllowed, ownedSubject } from '#app/modules/authorization/ability';
import type { ClientSession, UpdateQuery } from 'mongoose';
import type { ConversationRecord, MessageDocument, EntityId } from '#app/types/database';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import { HttpError } from '#app/shared/http-error';
import { recordConversationChange } from '#app/modules/sync/conversation-change.service';
import {
  messagePreview,
  messageSendFingerprint,
  publicMessage,
  withReplyPreviews,
} from '#app/modules/messages/message-presentation';

const loadMessage = (conversationId: EntityId, messageId: EntityId, session: ClientSession) =>
  Message.findOne({ _id: messageId, conversationId }).select('+sendFingerprint').session(session);

const saveMutation = async (
  conversation: Pick<ConversationRecord, '_id' | 'lastMessage' | 'participants'>,
  current: MessageDocument,
  content: string | undefined,
  session: ClientSession,
) => {
  if (current.clientMessageId && !current.sendFingerprint) {
    current.sendFingerprint = messageSendFingerprint(
      current.content,
      current.attachment?._id,
      current.replyToId,
      current.sharedPostId,
    );
  }
  current.revision = (current.revision ?? 0) + 1;
  if (content === undefined) {
    current.deletedAt = new Date();
    current.content = '';
    current.deletedAttachmentId = current.attachment?._id;
    current.attachment = undefined;
    current.imgUrl = undefined;
    current.replyToId = undefined;
    current.sharedPostId = undefined;
  } else {
    current.content = content;
    current.editedAt = new Date();
  }
  await current.save({ session });

  // Serialize mutations with membership changes and avoid replacing the preview of a newer message.
  const update: UpdateQuery<ConversationRecord> = { $inc: { messageMutationVersion: 1 } };
  if (conversation.lastMessage?._id === String(current._id)) {
    update.$set = {
      'lastMessage.content': messagePreview(current),
      'lastMessage.revision': current.revision,
    };
  }
  await Conversation.updateOne({ _id: conversation._id }, update, { session });
  await recordConversationChange(conversation._id, 'updated', session, [current._id]);
  await new MessageOutbox({
    _id: new mongoose.Types.ObjectId(),
    messageId: current._id,
    conversationId: conversation._id,
    recipients: conversation.participants.map(({ userId }) => userId),
    kind: 'message-updated',
  }).save({ session });
  return publicMessage(current);
};

// Only the report resolution service calls this, after authorizing the moderator in its transaction.
export const removeReportedMessage = async (
  { conversationId, messageId }: { conversationId: EntityId; messageId: EntityId },
  session: ClientSession,
) => {
  const conversation = await Conversation.findById(conversationId)
    .select('participants lastMessage')
    .session(session)
    .lean();
  if (!conversation) return;
  const message = await loadMessage(conversationId, messageId, session);
  if (message && !message.deletedAt) await saveMutation(conversation, message, undefined, session);
};

export const mutateMessage = async (
  conversationId: EntityId,
  messageId: EntityId,
  userId: EntityId,
  { revision, content }: { revision: number; content?: string },
) => {
  const deleting = content === undefined;
  const message = await mongoose.connection.transaction(
    async (session) => {
      const conversation = await Conversation.findOne({
        _id: conversationId,
        'participants.userId': userId,
      })
        .select('participants lastMessage')
        .session(session)
        .lean();
      if (!conversation) throw new HttpError(404, 'Conversation not found');

      const current = await loadMessage(conversationId, messageId, session);
      if (!current) throw new HttpError(404, 'Message not found in this conversation');
      assertAllowed(
        { id: userId },
        deleting ? 'delete' : 'edit',
        ownedSubject('Message', {
          senderId: String(current.senderId),
          memberIds: conversation.participants.map(({ userId }) => String(userId)),
        }),
        'Only the sender can change this message',
      );
      if (deleting && current.deletedAt) return publicMessage(current);
      if (current.deletedAt) throw new HttpError(409, 'This message has been deleted');
      if (!deleting && current.content === content) return publicMessage(current);
      if ((current.revision ?? 0) !== revision)
        throw new HttpError(409, 'The message changed. Reload it and try again.');

      return saveMutation(conversation, current, content, session);
    },
    { writeConcern: { w: 'majority' } },
  );
  return (await withReplyPreviews([message]))[0];
};
