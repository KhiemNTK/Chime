import { create } from "zustand";
import type { MessageReceiptSummary } from "@/types/chat";

const merge = (
  previous: MessageReceiptSummary | undefined,
  next: MessageReceiptSummary,
): MessageReceiptSummary => ({
  messageId: next.messageId,
  deliveredTo: [
    ...new Set([
      ...(previous?.deliveredTo ?? []),
      ...next.deliveredTo,
      ...next.readBy,
    ]),
  ],
  readBy: [...new Set([...(previous?.readBy ?? []), ...next.readBy])],
});
export const useMessageReceiptStore = create<{
  receipts: Record<string, MessageReceiptSummary>;
  conversations: Record<string, string>;
  apply: (items: MessageReceiptSummary[], conversationId: string) => void;
  forget: (conversationId: string) => void;
}>((set) => ({
  receipts: {},
  conversations: {},
  forget: (conversationId) =>
    set((state) => ({
      receipts: Object.fromEntries(
        Object.entries(state.receipts).filter(
          ([id]) => state.conversations[id] !== conversationId,
        ),
      ),
      conversations: Object.fromEntries(
        Object.entries(state.conversations).filter(
          ([, id]) => id !== conversationId,
        ),
      ),
    })),
  apply: (items, conversationId) =>
    set((state) => {
      if (!items.length) return state;
      const receipts = { ...state.receipts };
      const conversations = { ...state.conversations };
      for (const item of items) {
        const next = merge(receipts[item.messageId], item);
        delete receipts[item.messageId];
        receipts[item.messageId] = next;
        conversations[item.messageId] = conversationId;
      }
      const ids = Object.keys(receipts);
      for (const id of ids.slice(0, Math.max(0, ids.length - 5000))) {
        delete receipts[id];
        delete conversations[id];
      }
      return { receipts, conversations };
    }),
}));

export const mergeMessageReceipts = merge;
