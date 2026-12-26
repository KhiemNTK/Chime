import { isAxiosError } from "axios";
import api from "@/lib/axios";
import { useAuthStore } from "@/stores/useAuthStore";
import { canReceiveConversation, useChatStore } from "@/stores/useChatStore";
import { useMessageReceiptStore } from "@/stores/useMessageReceiptStore";
import type {
  Message,
  MessageReceiptsChanged,
  ReadReceipt,
} from "@/types/chat";

type Ack = { conversationId: string; id: string; read: boolean };
const pending = new Map<string, Ack>();
const confirmed = new Map<string, boolean>();
let timer: ReturnType<typeof setTimeout> | undefined;
let request: AbortController | undefined;
let generation = 0;
let delay = 500;

export const resetMessageReceipts = () => {
  generation++;
  clearTimeout(timer);
  timer = undefined;
  request?.abort();
  request = undefined;
  pending.clear();
  confirmed.clear();
  delay = 500;
  useMessageReceiptStore.setState({ receipts: {}, conversations: {} });
};

const schedule = (wait = 250) => {
  if (timer || request || !pending.size) return;
  timer = setTimeout(() => {
    timer = undefined;
    void flushMessageReceipts();
  }, wait);
};

export const receiveMessages = (
  messages: Message[],
  expectedUserId?: string,
) => {
  if (!expectedUserId || useAuthStore.getState().user?._id !== expectedUserId)
    return;
  const visible = messages.filter((message) =>
    canReceiveConversation(message.conversationId),
  );
  if (visible.length) {
    useMessageReceiptStore.getState().apply(
      visible.flatMap(({ receipts }) => (receipts ? [receipts] : [])),
      visible[0].conversationId,
    );
  }
  for (const message of visible) queueMessageReceipt(message, false);
};

export const forgetConversationReceipts = (conversationId: string) => {
  for (const [key, item] of pending)
    if (item.conversationId === conversationId) pending.delete(key);
  for (const key of confirmed.keys())
    if (key.startsWith(conversationId + "/")) confirmed.delete(key);
  useMessageReceiptStore.getState().forget(conversationId);
};

export const queueMessageReceipt = (
  message: Pick<Message, "_id" | "conversationId">,
  read: boolean,
) => {
  if (
    !useAuthStore.getState().accessToken ||
    !canReceiveConversation(message.conversationId)
  )
    return;
  const key = message.conversationId + "/" + message._id;
  if (confirmed.get(key) === true || (!read && confirmed.has(key))) return;
  pending.set(key, {
    conversationId: message.conversationId,
    id: message._id,
    read: read || pending.get(key)?.read || false,
  });
  if (pending.size > 5000) pending.delete(pending.keys().next().value!);
  schedule();
};

export const flushMessageReceipts = async () => {
  if (
    request ||
    !pending.size ||
    !navigator.onLine ||
    !useAuthStore.getState().accessToken
  )
    return;
  clearTimeout(timer);
  timer = undefined;
  const version = generation;
  const controller = new AbortController();
  request = controller;
  const first = pending.values().next().value;
  if (!first) {
    request = undefined;
    return;
  }
  const batch = [...pending.entries()]
    .filter(([, item]) => item.conversationId === first.conversationId)
    .slice(0, 100);
  let retry = 0;
  try {
    const { data } = await api.post<
      MessageReceiptsChanged & { readReceipt?: ReadReceipt }
    >(
      `/conversations/${first.conversationId}/receipts`,
      {
        deliveredIds: batch
          .filter(([, item]) => !item.read)
          .map(([, item]) => item.id),
        readIds: batch
          .filter(([, item]) => item.read)
          .map(([, item]) => item.id),
      },
      { signal: controller.signal, timeout: 8000 },
    );
    if (version !== generation || !canReceiveConversation(first.conversationId))
      return;
    useMessageReceiptStore.getState().apply(data.receipts, data.conversationId);
    if (data.readReceipt)
      useChatStore.getState().applyReadReceipt(data.readReceipt);
    for (const [key, item] of batch) {
      confirmed.set(key, item.read || confirmed.get(key) || false);
      if (pending.get(key) === item) pending.delete(key);
    }
    while (confirmed.size > 5000)
      confirmed.delete(confirmed.keys().next().value!);
    delay = 500;
  } catch (error) {
    if (version !== generation) return;
    if (
      isAxiosError(error) &&
      [400, 403, 404].includes(error.response?.status ?? 0)
    ) {
      for (const [key, item] of pending)
        if (item.conversationId === first.conversationId) pending.delete(key);
    } else {
      retry = delay;
      delay = Math.min(delay * 2, 30_000);
    }
  } finally {
    if (version === generation) {
      request = undefined;
      schedule(retry);
    }
  }
};
