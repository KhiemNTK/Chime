import { conversationSubject, defineAbility } from '#app/modules/authorization/ability';
import type { mongo } from 'mongoose';
import mongoose from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import Message from '#app/modules/messages/message.model';
import MessageOutbox from '#app/modules/messages/message-outbox.model';
import { userRoom } from '#app/socket/conversationRooms';
import { createSocketEventBatch } from '#app/socket/mongoTransport';
import {
  buildNewMessageEvent,
  withReplyPreviews,
} from '#app/modules/messages/message-presentation';
import { enqueuePushDeliveries } from '#app/modules/notifications/push-delivery.service';

type EventCollection = Pick<mongo.Collection, 'insertMany'>;

const batchSize = 32;

export const dispatchMessageBatch = async (
  collection: EventCollection,
  { enablePush = false }: { enablePush?: boolean } = {},
) => {
  const pending = await MessageOutbox.find().select('_id').sort('_id').limit(batchSize).lean();
  if (!pending.length) return 0;
  const filter = { _id: { $in: pending.map(({ _id }) => _id) } };

  return mongoose.connection.transaction(
    async (session) => {
      const batch = await MessageOutbox.find(filter).sort('_id').session(session).lean();
      if (!batch.length) return 0;

      // A competing dispatcher conflicts here. The delete and adapter inserts commit together.
      await MessageOutbox.deleteMany(filter, { session });
      const conversations = await Conversation.find({
        _id: { $in: batch.map(({ conversationId }) => conversationId) },
      })
        .select(
          'participants channel.groupId lastMessage lastMessageAt messageSequence seenBy unreadCounts',
        )
        .session(session)
        .lean();
      const messages = await withReplyPreviews(
        await Message.find({
          _id: { $in: batch.map((event) => event.messageId ?? event._id) },
        })
          .session(session)
          .lean(),
        session,
      );
      const byConversation = new Map(
        conversations.map((conversation) => [String(conversation._id), conversation]),
      );
      const byMessage = new Map(messages.map((message) => [String(message._id), message]));
      const { documents, emitter } = createSocketEventBatch();

      for (const event of batch) {
        const conversation = byConversation.get(String(event.conversationId));
        const message = byMessage.get(String(event.messageId ?? event._id));
        if (!conversation || !message) continue;
        const resource = conversationSubject(conversation);
        const recipients = new Set(event.recipients.map(String));
        const rooms = conversation.participants
          .map(({ userId }) => String(userId))
          .filter(
            (userId) =>
              recipients.has(userId) && defineAbility({ id: userId }).can('read', resource),
          )
          .map(userRoom);
        if (rooms.length)
          emitter
            .to(rooms)
            .emit(event.kind ?? 'new-message', buildNewMessageEvent(conversation, message));
      }

      if (documents.length) await collection.insertMany(documents, { session });
      if (enablePush) await enqueuePushDeliveries(batch, byConversation, byMessage, session);
      return batch.length;
    },
    { maxCommitTimeMS: 3000, writeConcern: { w: 'majority' } },
  );
};

export const startMessageDispatcher = (
  collection: EventCollection,
  options?: { enablePush?: boolean },
) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let task: Promise<void> | undefined;
  let failures = 0;
  const run = async () => {
    let wait = 250;
    try {
      const processed = await dispatchMessageBatch(collection, options);
      failures = 0;
      if (processed === batchSize) wait = 0;
    } catch (error) {
      failures++;
      wait = Math.min(1000 * 2 ** Math.min(failures - 1, 5), 30_000);
      if (!stopped)
        console.error(
          'Message dispatch failed:',
          error instanceof Error ? error.message : String(error),
        );
    } finally {
      if (!stopped)
        timer = setTimeout(() => {
          task = run();
        }, wait);
    }
  };

  task = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await task;
  };
};
