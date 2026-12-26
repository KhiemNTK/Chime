import type { Conversation, Message } from "@/types/chat";

export type ChatCheckpoint = {
  userId: string;
  conversationId: string;
  cursor: string;
  conversation: Conversation;
  messages: Message[];
  nextHistoryCursor: string | null;
  savedAt: number;
  lastAccessedAt: number;
};
const storeName = "checkpoints";
let connection: Promise<IDBDatabase> | undefined;
const open = () => {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chime-chat-sync", 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore(storeName, { keyPath: ["userId", "conversationId"] })
        .createIndex("user", "userId");
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onclose = database.onversionchange = () => {
        database.close();
        connection = undefined;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    connection = undefined;
    throw error;
  });
  return connection;
};
const transact = async <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
) => {
  const db = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    tx.onabort = () =>
      reject(tx.error ?? new Error("Chat cache transaction aborted"));
    try {
      const request = run(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request?.result);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
};

export const chatSyncCache = {
  async list(userId: string) {
    const items = await transact<ChatCheckpoint[]>("readonly", (store) =>
      store.index("user").getAll(userId),
    );
    return (items ?? []).sort(
      (a, b) => (b.lastAccessedAt ?? b.savedAt) - (a.lastAccessedAt ?? a.savedAt),
    );
  },
  async get(userId: string, conversationId: string) {
    return transact<ChatCheckpoint>("readonly", (store) =>
      store.get([userId, conversationId]),
    );
  },
  put: (
    checkpoint: ChatCheckpoint,
    valid: () => boolean,
    expectedCursor?: string,
  ) =>
    transact("readwrite", (store) => {
      if (!valid()) return;
      const write = () => {
        if (!valid()) return;
        const messages = checkpoint.messages.slice(-200);
        store.put({
          ...checkpoint,
          messages,
          nextHistoryCursor:
            checkpoint.messages.length > messages.length
              ? messages[0]._id
              : checkpoint.nextHistoryCursor,
        });
        const request = store.index("user").getAll(checkpoint.userId);
        request.onsuccess = () => {
          const rows = request.result as ChatCheckpoint[];
          for (const row of rows
            .sort(
              (a, b) => (b.lastAccessedAt ?? b.savedAt) - (a.lastAccessedAt ?? a.savedAt),
            )
            .slice(10))
            store.delete([row.userId, row.conversationId]);
        };
      };
      const request = store.get([
        checkpoint.userId,
        checkpoint.conversationId,
      ]);
      request.onsuccess = () => {
        const existing = request.result as ChatCheckpoint | undefined;
        if (expectedCursor !== undefined && existing?.cursor !== expectedCursor) return;
        // Another tab may already have saved a newer checkpoint.
        if (expectedCursor === undefined && existing &&
            Number(existing.cursor.split(":")[2]) > Number(checkpoint.cursor.split(":")[2])) return;
        try {
          write();
        } catch {
          store.transaction.abort();
        }
      };
    }),
  remove: (userId: string, conversationId: string) =>
    transact("readwrite", (store) => store.delete([userId, conversationId])),
  clear: (userId: string) =>
    transact("readwrite", (store) => {
      const request = store.index("user").openKeyCursor(userId);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    }),
};
