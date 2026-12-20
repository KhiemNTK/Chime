import type { PendingMessage } from "@/types/chat";

export type OfflineMessage = Pick<PendingMessage,
  "clientMessageId" | "conversationId" | "senderId" | "type" | "content" | "replyToId" | "error"
> & { queuedAt: number; status: "queued" | "failed" };

const storeName = "messages";
let connection: Promise<IDBDatabase> | undefined;

function openOutbox() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chime-message-outbox", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, {
        keyPath: ["senderId", "clientMessageId"],
      });
      store.createIndex("sender", "senderId");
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
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const database = await openOutbox();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, mode);
    tx.onabort = () => reject(tx.error);
    const request = run(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request?.result);
  });
}

const keyFor = ({ senderId, clientMessageId }: OfflineMessage) => [senderId, clientMessageId];

export const messageOutbox = {
  async list(senderId: string) {
    const rows = await transaction<OfflineMessage[]>("readonly", (store) =>
      store.index("sender").getAll(senderId),
    );
    return (rows ?? []).sort((a, b) => a.queuedAt - b.queuedAt);
  },
  put: (message: OfflineMessage) => transaction("readwrite", (store) => store.put(message)),
  setStatus: (message: OfflineMessage) => transaction("readwrite", (store) => {
    const lookup = store.get(keyFor(message));
    lookup.onsuccess = () => {
      if (lookup.result) store.put(message);
    };
  }),
  remove: (senderId: string, clientMessageId: string) =>
    transaction("readwrite", (store) => store.delete([senderId, clientMessageId])),
  clear: (senderId: string) => transaction("readwrite", (store) => {
    const lookup = store.index("sender").openKeyCursor(senderId);
    lookup.onsuccess = () => {
      const cursor = lookup.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
  }),
};
