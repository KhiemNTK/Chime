import { chatSyncCache, type ChatCheckpoint } from "@/lib/chatSyncCache";
import { mergeChatSync } from "@/lib/mergeChatSync";
import { boundMessageWindow, mergeHistoryPage } from '@/lib/messageWindow';
import { receiveMessages } from "@/lib/messageReceipts";
import { useMessageReceiptStore } from "@/stores/useMessageReceiptStore";
import { resetMessageReceipts, forgetConversationReceipts } from "@/lib/messageReceipts";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChatState } from "@/types/store";
import type { Conversation, Message, PendingMessage } from "@/types/chat";
import { isAxiosError } from "axios";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "./useAuthStore";
import { isTemporaryHttpError } from "@/lib/httpErrors";
import { messageOutbox, type OfflineMessage } from "@/lib/messageOutbox";
import { toast } from "sonner";
import { applyMessageUpdates, appendMessage, clearConfirmedMessages, compareConversations, compareMessages, deduplicateDirectConversations, filterValidConversations, messagePreview, updateMessageState } from "@/lib/chat.utils";

const syncRequests = new Map<string, { promise: Promise<void>; controller: AbortController }>();
const syncFailures = new Set<string>();
const historyRequests = new Map<string, AbortController>();
let cacheWarningShown = false;
let conversationRequest: Promise<void> | undefined;
let refreshQueued = false;
let historyGeneration = 0;
let conversationGeneration = 0;
const conversationDetails = new Map<string, Promise<void>>();
const revokedGroups = new Map<string, number>();
let outboxGeneration = 0;
let restoredOutbox: { userId: string; ready: Promise<void>; loading: boolean } | undefined;
let drainingGeneration: number | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 1000;
let lastQueuedAt = 0;

const groupRevision = (conversation?: Conversation) => conversation?.group?.revision ?? 0;
const isAccessible = (conversation: Conversation) =>
  conversation.type !== "group" ||
  groupRevision(conversation) > (revokedGroups.get(conversation._id) ?? -1);

const hasGroupAccess = (conversationId: string, conversations: Conversation[]) =>
  !revokedGroups.has(conversationId) ||
  conversations.some((item) => item._id === conversationId && isAccessible(item));

export const canReceiveConversation = (conversationId: string) =>
  hasGroupAccess(conversationId, useChatStore.getState().conversations);

const mergeConversations = (items: Conversation[], activeId: string | null) => {
  const unique = [...new Map(items.filter(isAccessible).map((item) => [item._id, item])).values()];
  const merged = deduplicateDirectConversations(unique.filter(filterValidConversations));
  const active = unique.find((item) => item._id === activeId);
  if (active && !merged.includes(active)) merged.push(active);
  return merged.sort(compareConversations);
};

const forgetPending = (message: PendingMessage) => {
  if (message.queuedAt === undefined) return;
  void messageOutbox.remove(message.senderId, message.clientMessageId)
    .catch(() => console.error("Could not remove a local outbox entry"));
};

const confirmPending = (outgoing: ChatState["outgoingMessages"], confirmed: Message[]) => {
  const remaining = clearConfirmedMessages(outgoing, confirmed);
  if (remaining === outgoing) return remaining;
  for (const { clientMessageId } of confirmed) {
    if (clientMessageId && outgoing[clientMessageId] && !remaining[clientMessageId]) {
      forgetPending(outgoing[clientMessageId]);
    }
  }
  return remaining;
};

const setPending = (id: string, patch: Partial<PendingMessage>) => {
  useChatStore.setState((state) => {
    const current = state.outgoingMessages[id];
    if (!current) return state;
    return { outgoingMessages: { ...state.outgoingMessages, [id]: { ...current, ...patch } } };
  });
};

const saveOffline = async (message: PendingMessage) => {
  const { clientMessageId, senderId, conversationId, type, content, replyToId, queuedAt } = message;
  if (queuedAt === undefined) return;
  try {
    await messageOutbox.put({ clientMessageId, senderId, conversationId, type, content, replyToId, queuedAt, status: "queued" });
    setPending(clientMessageId, { status: "queued", error: undefined });
    void syncMessageOutbox();
  } catch {
    setPending(clientMessageId, { status: "failed", error: "Could not save on this device. Retry to keep this message." });
  }
};

const transmit = async (pending: PendingMessage) => {
  const { user, accessToken } = useAuthStore.getState();
  const generation = outboxGeneration;
  const offlineText = pending.queuedAt !== undefined;
  const isCurrent = () => outboxGeneration === generation && useAuthStore.getState().user?._id === pending.senderId;
  if (!user || user._id !== pending.senderId || (offlineText && !accessToken)) return false;

  try {
    let attachmentId = pending.attachmentId;
    if (pending.file && !attachmentId) {
      attachmentId = await chatService.uploadAttachment(
        pending.conversationId, pending.clientMessageId, pending.file,
        (uploadProgress) => {
          useChatStore.setState((state) => {
            const current = state.outgoingMessages[pending.clientMessageId];
            if (!current || current.attachmentId || current.uploadProgress === uploadProgress) return state;
            return { outgoingMessages: { ...state.outgoingMessages, [pending.clientMessageId]: { ...current, uploadProgress } } };
          });
        },
      );
      const current = useChatStore.getState().outgoingMessages[pending.clientMessageId];
      if (!current || !isCurrent()) return false;
      useChatStore.setState((state) => ({
        outgoingMessages: { ...state.outgoingMessages, [pending.clientMessageId]: { ...current, attachmentId } },
      }));
    }
    const { message, replayed } = await chatService.sendMessage({ ...pending, attachmentId });
    forgetPending(pending);
    if (!isCurrent()) return false;
    useChatStore.setState((state) =>
      state.outgoingMessages[pending.clientMessageId]
        ? updateMessageState(state, applyMessageUpdates(message, state.messageUpdates), message.conversationId, user)
        : state,
    );
    if (replayed) void useChatStore.getState().fetchConversation(message.conversationId);
  } catch (error) {
    if (!isCurrent()) return false;
    const response = isAxiosError<{ message?: string }>(error) ? error.response : undefined;
    if (offlineText && isTemporaryHttpError(error)) {
      setPending(pending.clientMessageId, { status: "queued" });
      return true;
    }
    const message = response?.data?.message;
    setPending(pending.clientMessageId, {
      ...(response?.status === 410 && { attachmentId: undefined }),
      status: "failed",
      error: message,
    });
    if (pending.queuedAt !== undefined) {
      const failed: OfflineMessage = {
        ...pending, queuedAt: pending.queuedAt, status: "failed", error: message,
      };
      await messageOutbox.setStatus(failed).catch(() => console.error("Could not update a local outbox entry"));
    }
  }
  return false;
};

export async function syncMessageOutbox(wake = false) {
  const userId = useAuthStore.getState().user?._id;
  if (!userId) return;
  const generation = outboxGeneration;
  if (restoredOutbox?.userId !== userId || (wake && !restoredOutbox.loading)) {
    const before = useChatStore.getState().outgoingMessages;
    const ready = messageOutbox.list(userId).then((entries) => {
      if (generation !== outboxGeneration) return;
      useChatStore.setState((state) => {
        const outgoing = { ...state.outgoingMessages };
        const savedIds = new Set(entries.map(({ clientMessageId }) => clientMessageId));
        for (const [id, entry] of Object.entries(before)) {
          if (outgoing[id] === entry && entry.status === "queued" && !savedIds.has(id)) delete outgoing[id];
        }
        for (const entry of entries) {
          if (hasGroupAccess(entry.conversationId, state.conversations)) {
            outgoing[entry.clientMessageId] ??= entry;
          } else {
            forgetPending(entry);
          }
        }
        return { outgoingMessages: confirmPending(outgoing, Object.values(state.messages).flatMap(({ items }) => items)) };
      });
    }).catch(() => {
      if (generation !== outboxGeneration) return;
      restoredOutbox = undefined;
      toast.error("Could not restore queued messages from this device.");
    }).finally(() => {
      if (restoredOutbox?.ready === ready) restoredOutbox.loading = false;
    });
    restoredOutbox = { userId, ready, loading: true };
  }
  await restoredOutbox.ready;
  if (generation !== outboxGeneration || drainingGeneration === generation) return;
  if (wake) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    retryDelay = 1000;
  }
  if (retryTimer || !navigator.onLine || !useAuthStore.getState().accessToken) return;

  drainingGeneration = generation;
  try {
    while (generation === outboxGeneration && navigator.onLine && useAuthStore.getState().accessToken) {
      const next = Object.values(useChatStore.getState().outgoingMessages)
        .filter((item) => item.status === "queued" && item.senderId === userId)
        .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))[0];
      if (!next) return;
      setPending(next.clientMessageId, { status: "sending" });
      if (await transmit(next)) {
        if (generation !== outboxGeneration) return;
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          void syncMessageOutbox();
        }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
        return;
      }
      retryDelay = 1000;
    }
  } finally {
    if (drainingGeneration === generation) drainingGeneration = undefined;
  }
}

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      conversations: [],
      messages: {},
      activeConversationId: null,
      outgoingMessages: {},
      messageUpdates: {},
      convoLoading: false,
      nextConversationCursor: null,
      conversationPageLoading: false,
      conversationPageError: false,
      syncStatus: "idle",

      setActiveConversation: (id) => set({ activeConversationId: id, initialMessageContext: undefined }),

      openConversation: (conversation, context) => {
        if (!isAccessible(conversation)) return;
        set((state) => {
          const current = state.conversations.find(
            ({ _id }) => _id === conversation._id,
          );
          const latest =
            current && compareConversations(current, conversation) <= 0
              ? current
              : conversation;
          return {
            conversations: mergeConversations(
              [...state.conversations, latest],
              conversation._id,
            ),
            activeConversationId: conversation._id,
            initialMessageContext: context && { conversationId: conversation._id, context },
          };
        });
        void get().syncConversation(conversation._id);
      },

      reset: () => {
        for (const controller of historyRequests.values()) controller.abort();
        historyRequests.clear();
        for (const request of syncRequests.values()) request.controller.abort();
        syncRequests.clear();
        syncFailures.clear();
        cacheWarningShown = false;
        resetMessageReceipts();
        historyGeneration += 1;
        conversationGeneration += 1;
        outboxGeneration += 1;
        restoredOutbox = undefined;
        clearTimeout(retryTimer);
        retryTimer = undefined;
        retryDelay = 1000;
        conversationDetails.clear();
        revokedGroups.clear();
        set({
          conversations: [],
          messages: {},
          activeConversationId: null,
          initialMessageContext: undefined,
          syncStatus: "idle",
          outgoingMessages: {},
          messageUpdates: {},
          convoLoading: false,
          nextConversationCursor: null,
          conversationPageLoading: false,
          conversationPageError: false,
        });
      },

      fetchConversations: (refreshAfterCurrent = false) => {
        if (conversationRequest) {
          refreshQueued ||= refreshAfterCurrent;
          return conversationRequest;
        }

        set({ convoLoading: get().conversations.length === 0, conversationPageError: false });
        conversationRequest = (async () => {
          do {
            refreshQueued = false;
            const generation = ++conversationGeneration;
            set({ conversationPageLoading: false });
            const userId = useAuthStore.getState().user?._id;
            const before = new Map(get().conversations.map((conversation) => [conversation._id, conversation]));
            try {
              const { conversations, nextCursor } = await chatService.fetchConversations();
              if (generation !== conversationGeneration || useAuthStore.getState().user?._id !== userId) {
                refreshQueued ||= !!useAuthStore.getState().user;
                continue;
              }

              set((state) => {
                const current = new Map(state.conversations.map((conversation) => [conversation._id, conversation]));
                const page = conversations.map((conversation) => {
                  const live = current.get(conversation._id);
                  current.delete(conversation._id);
                  return live && live !== before.get(conversation._id) &&
                    (groupRevision(live) > groupRevision(conversation) ||
                      (groupRevision(live) === groupRevision(conversation) &&
                        (live.lastMessage?._id === conversation.lastMessage?._id || compareConversations(live, conversation) < 0)))
                    ? live : conversation;
                });
                const retained = [...current.values()].filter((conversation) =>
                  !before.has(conversation._id) || conversation._id === state.activeConversationId,
                );
                return {
                  conversations: mergeConversations([...page, ...retained], state.activeConversationId),
                  nextConversationCursor: nextCursor ?? null,
                };
              });
            } catch (error) {
              console.error("Failed to fetch conversations", error);
            }
          } while (refreshQueued);
        })().finally(() => {
          conversationRequest = undefined;
          set({ convoLoading: false });
        });
        return conversationRequest;
      },

      fetchConversation: (id) => {
        const currentRequest = conversationDetails.get(id);
        if (currentRequest) return currentRequest;

        const userId = useAuthStore.getState().user?._id;
        const before = get().conversations.find((conversation) => conversation._id === id);
        const request = chatService.fetchConversation(id).then((conversation) => {
          if (conversationDetails.get(id) !== request || useAuthStore.getState().user?._id !== userId || !isAccessible(conversation)) return;
          set((state) => {
            const live = state.conversations.find((item) => item._id === id);
            if (live && (groupRevision(live) > groupRevision(conversation) ||
              (groupRevision(live) === groupRevision(conversation) && live !== before &&
                compareConversations(live, conversation) <= 0))) return state;
            return { conversations: mergeConversations([...state.conversations, conversation], state.activeConversationId) };
          });
        }).catch((error) => {
          if (isAxiosError(error) && error.response?.status === 404 && before?.type === "group" &&
              conversationDetails.get(id) === request && useAuthStore.getState().user?._id === userId) {
            get().removeGroupAccess({ conversationId: id, revision: groupRevision(before) });
            return;
          }
          console.error("Failed to fetch conversation", error);
        }).finally(() => {
          if (conversationDetails.get(id) === request) conversationDetails.delete(id);
        });
        conversationDetails.set(id, request);
        return request;
      },

      refreshGroup: async ({ conversationId, revision }) => {
        const userId = useAuthStore.getState().user?._id;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const current = get().conversations.find(({ _id }) => _id === conversationId);
          if (useAuthStore.getState().user?._id !== userId ||
              (revokedGroups.get(conversationId) ?? -1) >= revision ||
              (current && groupRevision(current) >= revision)) return;

          // An existing details request may have started before this group change.
          await get().fetchConversation(conversationId);
        }
      },

      removeGroupAccess: ({ conversationId, revision, groupId }) => {
        const current = get().conversations.find(({ _id }) => _id === conversationId);
        if ((revokedGroups.get(conversationId) ?? -1) >= revision ||
            (current && groupRevision(current) > revision)) return;
        revokedGroups.set(conversationId, revision);
        conversationDetails.delete(conversationId);
        const parentId = groupId ?? current?.channel?.groupId;
        const removed = new Set([conversationId]);
        if (!parentId) {
          for (const child of get().conversations) {
            if (child.channel?.groupId !== conversationId) continue;
            removed.add(child._id);
            revokedGroups.set(child._id, Math.max(revokedGroups.get(child._id) ?? -1, groupRevision(child)));
            conversationDetails.delete(child._id);
          }
        }
        set((state) => {
          const messages = { ...state.messages };
          for (const id of removed) {
            historyRequests.get(id)?.abort();
            historyRequests.delete(id);
            syncFailures.delete(id);
            syncRequests.get(id)?.controller.abort();
            delete messages[id];
            forgetConversationReceipts(id);
            const userId = useAuthStore.getState().user?._id;
            if (userId) void chatSyncCache.remove(userId, id).catch(() => {});
          }
          for (const pending of Object.values(state.outgoingMessages)) {
            if (removed.has(pending.conversationId)) forgetPending(pending);
          }
          const isActive = !!state.activeConversationId && removed.has(state.activeConversationId);
          return {
            conversations: state.conversations.filter(({ _id }) => !removed.has(_id)),
            messages,
            outgoingMessages: Object.fromEntries(Object.entries(state.outgoingMessages).filter(
              ([, message]) => !removed.has(message.conversationId),
            )),
            messageUpdates: Object.fromEntries(Object.entries(state.messageUpdates).filter(
              ([, message]) => !removed.has(message.conversationId),
            )),
            activeConversationId: isActive
              ? (parentId && state.conversations.some(({ _id }) => _id === parentId) ? parentId : null)
              : state.activeConversationId,
            initialMessageContext: isActive ? undefined : state.initialMessageContext,
          };
        });
        if (parentId && get().activeConversationId === parentId && !get().messages[parentId]) {
          void get().fetchMessages(parentId);
        }
      },

      loadMoreConversations: async () => {
        const { nextConversationCursor: cursor, conversationPageLoading } = get();
        if (!cursor || conversationRequest || conversationPageLoading) return;

        const generation = conversationGeneration;
        set({ conversationPageLoading: true, conversationPageError: false });
        try {
          const { conversations, nextCursor } = await chatService.fetchConversations(cursor);
          if (generation !== conversationGeneration) return;
          set((state) => ({
            conversations: mergeConversations([...conversations, ...state.conversations], state.activeConversationId),
            nextConversationCursor: nextCursor,
          }));
        } catch (error) {
          if (generation === conversationGeneration) set({ conversationPageError: true });
          console.error("Failed to load more conversations", error);
        } finally {
          if (generation === conversationGeneration) set({ conversationPageLoading: false });
        }
      },

      syncConversation: (id) => {
        const existing = syncRequests.get(id);
        if (existing) return existing.promise;
        const userId = useAuthStore.getState().user?._id;
        if (!userId) return Promise.resolve();
        const generation = historyGeneration;
        const controller = new AbortController();
        const valid = () => generation === historyGeneration && useAuthStore.getState().user?._id === userId &&
          hasGroupAccess(id, get().conversations) && !controller.signal.aborted;
        set({ syncStatus: "syncing" });
        const task = (async () => {
          let checkpoint: ChatCheckpoint | undefined;
          try { checkpoint = await chatSyncCache.get(userId, id); } catch { /* Online sync can recover without a cache. */ }
          if (!valid()) return;
          if (checkpoint && !get().messages[id] && (!navigator.onLine || !useAuthStore.getState().accessToken)) {
            set((state) => ({
              conversations: mergeConversations([...state.conversations, checkpoint!.conversation], state.activeConversationId),
              messages: { ...state.messages, [id]: {
                items: checkpoint!.messages, nextCursor: checkpoint!.nextHistoryCursor,
                hasMore: !!checkpoint!.nextHistoryCursor,
              } },
            }));
          }
          if (!navigator.onLine || !useAuthStore.getState().accessToken) return;
          try {
            let more = true;
            while (more && valid()) {
              const before = get().conversations.find(({ _id }) => _id === id);
              const page = await chatService.syncConversation(id, checkpoint?.cursor, controller.signal);
              if (!valid()) return;
              const current = get().messages[id]?.newerCursor ? undefined : get().messages[id];
              if (checkpoint && current) checkpoint = { ...checkpoint, messages: current.items, nextHistoryCursor: current.nextCursor ?? null };
              const next = mergeChatSync(userId, page, checkpoint, current?.items);
              if (get().activeConversationId === id) next.lastAccessedAt = Date.now();
              try { await chatSyncCache.put(next, valid, checkpoint?.cursor); } catch {
                if (!cacheWarningShown && valid()) {
                  cacheWarningShown = true;
                  toast.warning("Offline history could not be saved on this device.");
                }
              }
              if (!valid()) return;
              set((state) => {
                const live = state.conversations.find(({ _id }) => _id === id);
                const newer = live && live !== before &&
                  ((live.messageSequence ?? 0) > (page.conversation.messageSequence ?? 0) ||
                  groupRevision(live) > groupRevision(page.conversation));
                let conversation = newer ? live : page.conversation;
                if (!newer && live && live !== before &&
                    live.lastMessage?._id === conversation.lastMessage?._id &&
                    groupRevision(live) === groupRevision(conversation)) {
                  conversation = {
                    ...conversation,
                    seenBy: [...new Set([...conversation.seenBy, ...live.seenBy].map(
                      (reader) => typeof reader === "string" ? reader : reader._id,
                    ))],
                    unreadCounts: {
                      ...conversation.unreadCounts,
                      [userId]: Math.min(conversation.unreadCounts[userId] ?? 0, live.unreadCounts[userId] ?? 0),
                    },
                  };
                }
                const items = new Map(next.messages.map((message) => [message._id, message]));
                for (const message of state.messages[id]?.items ?? []) {
                  const previous = items.get(message._id);
                  if ((previous && (message.revision ?? 0) > (previous.revision ?? 0)) ||
                      (!previous && (message.sequence ?? 0) > (page.conversation.messageSequence ?? 0))) items.set(message._id, message);
                }
                const browsing = state.messages[id];
                const window = browsing?.newerCursor && page.mode !== 'snapshot' ? {
                  ...browsing,
                  items: browsing.items.map((message) => {
                    const update = items.get(message._id);
                    return update && (update.revision ?? 0) > (message.revision ?? 0) ? update : message;
                  }),
                } : boundMessageWindow({
                  ...browsing, items: [...items.values()].sort(compareMessages),
                  newerCursor: null,
                  nextCursor: next.nextHistoryCursor, hasMore: !!next.nextHistoryCursor,
                });
                return {
                  conversations: mergeConversations([...state.conversations.filter((item) => item._id !== id), conversation], state.activeConversationId),
                  messages: { ...state.messages, [id]: window },
                  outgoingMessages: confirmPending(state.outgoingMessages, page.messages),
                };
              });
              for (const update of page.updates) get().applyMessageUpdate(update);
              receiveMessages(page.messages, userId);
              useMessageReceiptStore.getState().apply(page.receipts, id);
              if (page.stateChanged) {
                window.dispatchEvent(new CustomEvent("chime-sync-state-changed", { detail: id }));
                if (!page.conversation.channel) {
                  const children = (await chatSyncCache.list(userId).catch(() => []))
                    .filter((child) => String(child.conversation.channel?.groupId) === id);
                  if (!valid()) return;
                  for (let start = 0; start < children.length && valid(); start += 2) {
                    await Promise.all(children.slice(start, start + 2).map(
                      (child) => get().syncConversation(child.conversationId),
                    ));
                  }
                }
              }
              checkpoint = next;
              more = page.hasMore;
            }
            syncFailures.delete(id);
          } catch (error) {
            if (!valid()) return;
            if (isAxiosError(error) && [403, 404].includes(error.response?.status ?? 0)) {
              const current = get().conversations.find((item) => item._id === id);
              get().removeGroupAccess({ conversationId: id, revision: groupRevision(current), groupId: current?.channel?.groupId });
              await chatSyncCache.remove(userId, id).catch(() => {});
              syncFailures.delete(id);
            } else {
              syncFailures.add(id);
              console.error("Conversation sync failed", error);
            }
          }
        })().finally(() => {
          if (syncRequests.get(id)?.promise !== task) return;
          syncRequests.delete(id);
          if (generation === historyGeneration) set({
            syncStatus: syncRequests.size ? "syncing" : !navigator.onLine || !useAuthStore.getState().accessToken ? "offline" : syncFailures.size ? "error" : "idle",
          });
        });
        syncRequests.set(id, { promise: task, controller });
        return task;
      },

      syncAfterConnect: async () => {
        for (const controller of historyRequests.values()) controller.abort();
        historyRequests.clear();
        set((state) => ({ messages: Object.fromEntries(Object.entries(state.messages).map(
          ([id, page]) => [id, { ...page, loading: undefined }],
        )) }));
        ++historyGeneration;
        for (const request of syncRequests.values()) request.controller.abort();
        syncRequests.clear();
        const userId = useAuthStore.getState().user?._id;
        if (!userId) return;
        const generation = historyGeneration;
        const cached = await chatSyncCache.list(userId).catch(() => []);
        if (generation !== historyGeneration || useAuthStore.getState().user?._id !== userId) return;
        const ids = [...new Set([get().activeConversationId, ...Object.keys(get().messages), ...cached.map((item) => item.conversationId)].filter((id): id is string => !!id))];
        await get().fetchConversations(true);
        for (let start = 0; start < ids.length && generation === historyGeneration; start += 2) {
          await Promise.all(ids.slice(start, start + 2).map((id) => get().syncConversation(id)));
        }
        if (generation === historyGeneration && !syncRequests.size) set({
          syncStatus: !navigator.onLine ? "offline" : syncFailures.size ? "error" : "idle",
        });
      },

      fetchMessages: async (conversationId, direction = 'older') => {
        if (!navigator.onLine || !useAuthStore.getState().accessToken) return;
        const generation = historyGeneration;
        const { activeConversationId, messages } = get();
        const { user } = useAuthStore.getState();
        const convoId = conversationId ?? activeConversationId;

        if (!convoId || !hasGroupAccess(convoId, get().conversations) || historyRequests.has(convoId)) return;

        const current = messages[convoId];

        const nextCursor = direction === 'latest' ? undefined : direction === 'newer' ? current?.newerCursor : current?.nextCursor;
        if (nextCursor === null || (direction === 'newer' && !nextCursor)) return;
        const controller = new AbortController();
        historyRequests.set(convoId, controller);
        set((state) => ({ messages: { ...state.messages, [convoId]: {
          ...current, items: current?.items ?? [], hasMore: current?.hasMore ?? false,
          loading: direction, error: undefined,
        } } }));

        try {
          const { messages: fetched, cursor } =
            await chatService.fetchMessages(convoId, nextCursor, direction === 'newer' ? 'newer' : 'older', controller.signal);

          if (generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id ||
              !hasGroupAccess(convoId, get().conversations) || controller.signal.aborted) return;

          const processed = fetched.map((m) => ({
            ...m,
            isOwn: m.senderId === user?._id,
          }));

          set((state) => {
            const latest = state.messages[convoId];
            const actualCursor = direction === 'newer' ? latest?.newerCursor : latest?.nextCursor;
            if (direction !== 'latest' && actualCursor !== nextCursor) return state;
            return {
              outgoingMessages: confirmPending(state.outgoingMessages, processed),
              messages: {
                ...state.messages,
                [convoId]: mergeHistoryPage(latest, processed.map((message) => applyMessageUpdates(message, state.messageUpdates)), cursor, direction),
              },
            };
          });
          const checkpoint = user && await chatSyncCache.get(user._id, convoId).catch(() => undefined);
          const currentPage = get().messages[convoId];
          if (checkpoint && currentPage && !currentPage.newerCursor) await chatSyncCache.put({
            ...checkpoint, messages: currentPage.items, nextHistoryCursor: currentPage.nextCursor ?? null,
            savedAt: Date.now(), lastAccessedAt: Date.now(),
          }, () => generation === historyGeneration && useAuthStore.getState().user?._id === user?._id && hasGroupAccess(convoId, get().conversations), checkpoint.cursor).catch(() => {});
        } catch (error) {
          if (controller.signal.aborted || generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id) return;
          if (isAxiosError(error) && [403, 404].includes(error.response?.status ?? 0)) {
            get().removeGroupAccess({ conversationId: convoId, revision: groupRevision(get().conversations.find(({ _id }) => _id === convoId)) });
            return;
          }
          set((state) => ({ messages: { ...state.messages, [convoId]: { ...state.messages[convoId], error: direction } } }));
          console.error("Error when calling fetchMessages in store", error);
        } finally {
          if (historyRequests.get(convoId) === controller) {
            historyRequests.delete(convoId);
            if (generation === historyGeneration && get().messages[convoId]) set((state) => ({
              messages: { ...state.messages, [convoId]: { ...state.messages[convoId], loading: undefined } },
            }));
          }
        }
      },

      markAsSeen: async (conversationId, lastMessageId) => {
        try {
          const receipt = await chatService.markAsSeen(conversationId, lastMessageId);
          if (receipt) get().applyReadReceipt(receipt);
        } catch (error) {
          console.error("Error when calling markAsSeen in store", error);
        }
      },

      applyReadReceipt: ({ conversationId, lastMessageId, unreadCounts, seenBy }) => {
        set((state) => ({
          conversations: state.conversations.map((conversation) => {
            if (conversation._id !== conversationId || conversation.lastMessage?._id !== lastMessageId) {
              return conversation;
            }

            // For the same message, read receipts can only add readers and clear counts.
            const readers = new Set((conversation.seenBy ?? []).map(
              (reader) => typeof reader === "string" ? reader : reader._id,
            ));
            const counts = { ...conversation.unreadCounts };
            for (const reader of seenBy) {
              readers.add(reader);
              if (unreadCounts[reader] === 0) counts[reader] = 0;
            }
            return { ...conversation, seenBy: [...readers], unreadCounts: counts };
          }),
        }));
      },

      queueMessage: (conversation, value, file, replyToId) => {
        const { user, accessToken } = useAuthStore.getState();
        const content = value.trim();
        if (!user || (!content && !file) || content.length > 2000) return false;
        if (file && (!accessToken || !navigator.onLine)) {
          toast.error("Reconnect before sending attachments.");
          return false;
        }
        if (!file) lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);

        const pending: PendingMessage = {
          clientMessageId: crypto.randomUUID(),
          conversationId: conversation._id,
          type: conversation.type,
          senderId: user._id,
          content,
          replyToId,
          file,
          status: file ? "sending" : "saving",
          queuedAt: file ? undefined : lastQueuedAt,
        };
        set((state) => ({
          outgoingMessages: {
            ...state.outgoingMessages,
            [pending.clientMessageId]: pending,
          },
        }));
        if (file) void transmit(pending);
        else void saveOffline(pending);
        return true;
      },

      retryMessage: (clientMessageId) => {
        const pending = get().outgoingMessages[clientMessageId];
        if (pending?.status !== "failed") return;

        const attempt = {
          ...pending,
          status: pending.file ? "sending" as const : "saving" as const,
          error: undefined,
          uploadProgress: undefined,
        };
        set((state) => ({
          outgoingMessages: {
            ...state.outgoingMessages,
            [clientMessageId]: attempt,
          },
        }));
        if (attempt.file) void transmit(attempt);
        else void saveOffline(attempt);
      },

      dismissFailedMessage: (clientMessageId) => {
        set((state) => {
          const pending = state.outgoingMessages[clientMessageId];
          if (pending?.status !== "failed") return state;
          forgetPending(pending);
          const outgoingMessages = { ...state.outgoingMessages };
          delete outgoingMessages[clientMessageId];
          return { outgoingMessages };
        });
      },

      addMessage: async (message) => {
        const generation = historyGeneration;
        const { user } = useAuthStore.getState();
        const convoId = message.conversationId;
        const { messages, fetchMessages } = get();
        if (!messages[convoId]) await fetchMessages(convoId);
        if (generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id ||
            !hasGroupAccess(convoId, get().conversations)) return;

        const receivedMessage = { ...message, isOwn: message.senderId === user?._id };
        set((state) => {
          const updated = appendMessage(state.messages, convoId, applyMessageUpdates(receivedMessage, state.messageUpdates));
          const outgoingMessages = confirmPending(state.outgoingMessages, [receivedMessage]);
          if (updated === state.messages && outgoingMessages === state.outgoingMessages) return state;
          return { messages: updated, outgoingMessages };
        });
      },

      applyMessageUpdate: (message) => {
        const revision = message.revision ?? 0;
        set((state) => {
          if (!hasGroupAccess(message.conversationId, state.conversations) ||
              revision <= (state.messageUpdates[message._id]?.revision ?? 0)) return state;
          const messageUpdates = { ...state.messageUpdates };
          delete messageUpdates[message._id];
          messageUpdates[message._id] = message;
          const ids = Object.keys(messageUpdates);
          if (ids.length > 200) delete messageUpdates[ids[0]];
          const page = state.messages[message.conversationId];
          return {
            messageUpdates,
            messages: page ? {
              ...state.messages,
              [message.conversationId]: {
                ...page, items: page.items.map((item) => applyMessageUpdates(item, messageUpdates)),
              },
            } : state.messages,
            conversations: state.conversations.map((conversation) => {
              const lastMessage = conversation.lastMessage;
              if (conversation._id !== message.conversationId || lastMessage?._id !== message._id ||
                  (lastMessage.revision ?? 0) >= revision) return conversation;
              return { ...conversation, lastMessage: { ...lastMessage, revision, content: messagePreview(message) } };
            }),
          };
        });
      },

      updateConversation: (conversation) => {
        set((state) => ({
          conversations: state.conversations.map((current) => {
            if (current._id !== conversation._id ||
                (conversation.messageSequence !== undefined &&
                  (current.messageSequence ?? 0) > conversation.messageSequence) ||
                (conversation.lastMessage?._id && current.lastMessage?._id === conversation.lastMessage._id) ||
                (conversation.lastMessageAt && (current.lastMessageAt ?? "") > conversation.lastMessageAt)) {
              return current;
            }
            return { ...current, ...conversation };
          }).sort(compareConversations),
        }));
      },

    }),
    {
      name: "chat-storage",
      partialize: ({ conversations, activeConversationId }) => {
        const valid = conversations.filter((item) => !item.channel && filterValidConversations(item));
        const cached = valid.slice(0, 25);
        const parentId = conversations.find(({ _id }) => _id === activeConversationId)?.channel?.groupId;
        const active = valid.find(({ _id }) => _id === (parentId ?? activeConversationId));
        if (active && !cached.includes(active)) cached[cached.length - 1] = active;
        return { conversations: cached, activeConversationId: active?._id ?? null };
      },
    }
  )
);
