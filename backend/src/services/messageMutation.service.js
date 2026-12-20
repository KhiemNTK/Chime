import mongoose from 'mongoose';
import Conversation from '#app/models/Conversation';
import Message from '#app/models/Message';
import MessageOutbox from '#app/models/MessageOutbox';
import { HttpError } from '#app/services/auth.service';
import {
  messagePreview,
  messageSendFingerprint,
  publicMessage,
  withReplyPreviews,
} from '#app/utils/messageHelper';

export const mutateMessage = async (conversationId, messageId, userId, { revision, content }) => {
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

      const current = await Message.findOne({ _id: messageId, conversationId })
        .select('+sendFingerprint')
        .session(session);
      if (!current) throw new HttpError(404, 'Message not found in this conversation');
      if (!current.senderId.equals(userId))
        throw new HttpError(403, 'Only the sender can change this message');
      if (deleting && current.deletedAt) return publicMessage(current);
      if (current.deletedAt) throw new HttpError(409, 'This message has been deleted');
      if (!deleting && current.content === content) return publicMessage(current);
      if ((current.revision ?? 0) !== revision)
        throw new HttpError(409, 'The message changed. Reload it and try again.');

      if (current.clientMessageId && !current.sendFingerprint) {
        current.sendFingerprint = messageSendFingerprint(
          current.content,
          current.attachment?._id,
          current.replyToId,
        );
      }
      current.revision = revision + 1;
      if (deleting) {
        current.deletedAt = new Date();
        current.content = '';
        current.deletedAttachmentId = current.attachment?._id;
        current.attachment = undefined;
        current.imgUrl = undefined;
        current.replyToId = undefined;
      } else {
        current.content = content;
        current.editedAt = new Date();
      }
      await current.save({ session });

      // Serialize mutations with membership changes and avoid replacing the preview of a newer message.
      const update = { $inc: { messageMutationVersion: 1 } };
      if (conversation.lastMessage?._id === messageId) {
        update.$set = {
          'lastMessage.content': messagePreview(current),
          'lastMessage.revision': current.revision,
        };
      }
      await Conversation.updateOne({ _id: conversation._id }, update, { session });
      await new MessageOutbox({
        _id: new mongoose.Types.ObjectId(),
        messageId: current._id,
        conversationId: conversation._id,
        recipients: conversation.participants.map(({ userId }) => userId),
        kind: 'message-updated',
      }).save({ session });
      return publicMessage(current);
    },
    { writeConcern: { w: 'majority' } },
  );
  return (await withReplyPreviews([message]))[0];
};
