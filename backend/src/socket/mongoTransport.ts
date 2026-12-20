import type { mongo } from 'mongoose';
import type { ChimeServer, InterServerEvents, ServerEvents } from '#app/types/realtime';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdapter } from '@socket.io/mongo-adapter';
import { Emitter } from '@socket.io/mongo-emitter';

export const createSocketEventBatch = () => {
  const documents: mongo.Document[] = [];
  // The emitter builds the adapter format. The caller owns the actual Mongo write and transaction.
  const emitter = new Emitter<ServerEvents, InterServerEvents>(
    {
      insertOne: (document: mongo.Document) => {
        documents.push(document);
      },
    },
    '/',
    {
      addCreatedAtField: true,
    },
  );
  return { documents, emitter };
};

export const configureMongoTransport = async (io: ChimeServer, db: mongo.Db) => {
  const collection = db.collection('socket_events');
  await collection.createIndex({ createdAt: 1 }, { expireAfterSeconds: 600 });
  io.adapter(createAdapter(collection, { addCreatedAtField: true }));

  // A connected database does not imply the adapter's change stream is already consuming events.
  const event = 'chime:transport-ready';
  const token = randomUUID();
  let ready = false;
  const receive = (value: string) => {
    if (value === token) ready = true;
  };
  io.on(event, receive);
  try {
    for (let attempt = 0; attempt < 30 && !ready; attempt++) {
      const { documents, emitter } = createSocketEventBatch();
      emitter.serverSideEmit(event, token);
      await collection.insertOne(documents[0], { timeoutMS: 3000 });
      if (!ready) await delay(100);
    }
    if (!ready) throw new Error('Socket.IO MongoDB change stream is unavailable');
    return collection;
  } finally {
    io.off(event, receive);
  }
};
