import type { ChatCheckpoint } from "@/lib/chatSyncCache";
import type { ConversationSyncPage, Message } from "@/types/chat";
import { applyMessageUpdates, compareMessages } from "@/lib/chat.utils";
import { mergeMessageReceipts } from "@/stores/useMessageReceiptStore";

export const mergeChatSync = (
  userId: string,
  page: ConversationSyncPage,
  previous?: ChatCheckpoint,
  live: Message[] = [],
): ChatCheckpoint => {
  const messages = new Map<string, Message>();
  const incoming = [
    ...page.messages,
    ...page.updates.filter(
      ({ _id }) =>
        (previous?.messages ?? []).some((item) => item._id === _id) ||
        live.some((item) => item._id === _id),
    ),
  ];
  const changes = Object.fromEntries(
    page.updates.map((message) => [message._id, message]),
  );
  const base = page.mode === "snapshot" ? [] : (previous?.messages ?? []);
  for (const message of [...base, ...live]) {
    if (
      page.mode === "snapshot" &&
      (message.sequence ?? 0) <= (page.conversation.messageSequence ?? 0)
    )
      continue;
    messages.set(message._id, message);
  }
  for (const message of incoming) {
    const old = messages.get(message._id);
    if (!old || (message.revision ?? 0) >= (old.revision ?? 0))
      messages.set(message._id, {
        ...message,
        ...(old?.receipts && {
          receipts: mergeMessageReceipts(old.receipts, message.receipts ?? old.receipts),
        }),
      });
  }
  const receipts = new Map(page.receipts.map((item) => [item.messageId, item]));
  const ordered = [...messages.values()]
    .map((message) => {
      const current = applyMessageUpdates(message, changes);
      const receipt = receipts.get(current._id);
      return {
        ...current,
        isOwn: current.senderId === userId,
        ...(receipt && {
          receipts: mergeMessageReceipts(current.receipts, receipt),
        }),
      };
    })
    .sort(compareMessages);
  const nextHistoryCursor =
    page.mode === "snapshot"
      ? (page.nextHistoryCursor ?? null)
      : (previous?.nextHistoryCursor ?? null);
  return {
    userId,
    conversationId: page.conversation._id,
    cursor: page.cursor,
    conversation: page.conversation,
    messages: ordered,
    nextHistoryCursor,
    savedAt: Date.now(),
    lastAccessedAt: previous?.lastAccessedAt ?? 0,
  };
};
