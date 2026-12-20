import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChatState } from "@/types/store";
import type { Conversation, Message, PendingMessage } from "@/types/chat";
import { isAxiosError } from "axios";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "./useAuthStore";
import { applyMessageUpdates, appendMessage, clearConfirmedMessages, compareConversations, compareMessages, deduplicateDirectConversations, filterValidConversations, getMessageSyncAnchor, messagePreview, updateMessageState } from "@/lib/chat.utils";

let conversationRequest: Promise<void> | undefined;
let refreshQueued = false;
let historyGeneration = 0;
let conversationGeneration = 0;
const conversationDetails = new Map<string, Promise<void>>();
const revokedGroups = new Map<string, number>();

const groupRevision = (conversation?: Conversation) => conversation?.group?.revision ?? 0;
const isAccessible = (conversation: Conversation) =>
  conversation.type !== "group" ||
  groupRevision(conversation) > (revokedGroups.get(conversation._id) ?? -1);

const hasGroupAccess = (conversationId: string, conversations: Conversation[]) =>
  !revokedGroups.has(conversationId) ||
  conversations.some((item) => item._id === conversationId && isAccessible(item));

const mergeConversations = (items: Conversation[], activeId: string | null) => {
  const unique = [...new Map(items.filter(isAccessible).map((item) => [item._id, item])).values()];
  const merged = deduplicateDirectConversations(unique.filter(filterValidConversations));
  const active = unique.find((item) => item._id === activeId);
  if (active && !merged.includes(active)) merged.push(active);
  return merged.sort(compareConversations);
};

const transmit = async (pending: PendingMessage): Promise<void> => {
  const user = useAuthStore.getState().user;
  if (!user || user._id !== pending.senderId) return;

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
      if (!current) return;
      useChatStore.setState((state) => ({
        outgoingMessages: { ...state.outgoingMessages, [pending.clientMessageId]: { ...current, attachmentId } },
      }));
    }
    const { message, replayed } = await chatService.sendMessage({ ...pending, attachmentId });
    if (useAuthStore.getState().user?._id !== user._id) return;
    useChatStore.setState((state) =>
      state.outgoingMessages[pending.clientMessageId]
        ? updateMessageState(state, applyMessageUpdates(message, state.messageUpdates), message.conversationId, user)
        : state,
    );
    if (replayed) void useChatStore.getState().fetchConversation(message.conversationId);
  } catch (error) {
    const response = isAxiosError<{ message?: string }>(error) ? error.response : undefined;
    useChatStore.setState((state) => {
      const current = state.outgoingMessages[pending.clientMessageId];
      if (!current) return state;
      return {
        outgoingMessages: {
          ...state.outgoingMessages,
          [pending.clientMessageId]: {
            ...current,
            attachmentId: response?.status === 410 ? undefined : current.attachmentId,
            status: "failed",
            error: response?.data?.message,
          },
        },
      };
    });
  }
};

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
      messageLoading: false,

      setActiveConversation: (id) => set({ activeConversationId: id }),

      openConversation: (conversation) => {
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
          };
        });
        if (!get().messages[conversation._id])
          void get().fetchMessages(conversation._id);
      },

      reset: () => {
        historyGeneration += 1;
        conversationGeneration += 1;
        conversationDetails.clear();
        revokedGroups.clear();
        set({
          conversations: [],
          messages: {},
          activeConversationId: null,
          outgoingMessages: {},
          messageUpdates: {},
          convoLoading: false,
          nextConversationCursor: null,
          conversationPageLoading: false,
          conversationPageError: false,
          messageLoading: false,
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

      removeGroupAccess: ({ conversationId, revision }) => {
        const current = get().conversations.find(({ _id }) => _id === conversationId);
        if ((revokedGroups.get(conversationId) ?? -1) >= revision ||
            (current && groupRevision(current) > revision)) return;
        revokedGroups.set(conversationId, revision);
        conversationDetails.delete(conversationId);
        set((state) => {
          const messages = { ...state.messages };
          delete messages[conversationId];
          const isActive = state.activeConversationId === conversationId;
          return {
            conversations: state.conversations.filter(({ _id }) => _id !== conversationId),
            messages,
            outgoingMessages: Object.fromEntries(Object.entries(state.outgoingMessages).filter(
              ([, message]) => message.conversationId !== conversationId,
            )),
            messageUpdates: Object.fromEntries(Object.entries(state.messageUpdates).filter(
              ([, message]) => message.conversationId !== conversationId,
            )),
            activeConversationId: isActive ? null : state.activeConversationId,
            messageLoading: isActive ? false : state.messageLoading,
          };
        });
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

      syncAfterConnect: async (anchor) => {
        const generation = ++historyGeneration;
        const { activeConversationId, messages, fetchConversations } = get();
        const activePage = activeConversationId ? messages[activeConversationId] : undefined;
        // The other threads will reload from the newest page when opened.
        set({
          messages: activeConversationId && activePage ? { [activeConversationId]: activePage } : {},
          messageLoading: false,
        });
        const conversationSync = fetchConversations(true);
        if (!activeConversationId) return conversationSync;
        const activeConversationSync = get().fetchConversation(activeConversationId);

        const userId = useAuthStore.getState().user?._id;
        const lastCachedId = anchor.conversationId === activeConversationId
          ? anchor.lastMessageId
          : getMessageSyncAnchor(activePage);
        const fetched: Message[] = [];
        let cursor: string | null | undefined;
        let reachedCache = false;
        try {
          if (get().conversations.some(({ _id, type }) => _id === activeConversationId && type === "group")) {
            await activeConversationSync;
            if (!hasGroupAccess(activeConversationId, get().conversations)) return;
          }
          do {
            const page = await chatService.fetchMessages(activeConversationId, cursor ?? undefined);
            fetched.push(...page.messages);
            cursor = page.cursor;
            reachedCache = !!lastCachedId && page.messages.some((message) => message._id === lastCachedId);
          } while (cursor && lastCachedId && !reachedCache);

          if (generation !== historyGeneration || useAuthStore.getState().user?._id !== userId ||
              !hasGroupAccess(activeConversationId, get().conversations)) return;
          set((state) => {
            const current = state.messages[activeConversationId];
            const byId = new Map<string, Message>(fetched.map((message) => [message._id, {
              ...applyMessageUpdates(message, state.messageUpdates),
              isOwn: message.senderId === userId,
            }]));
            const newestFetched = fetched.reduce<Message | undefined>((newest, message) =>
              !newest || compareMessages(message, newest) > 0 ? message : newest, undefined);
            for (const message of current?.items ?? []) {
              if (!byId.has(message._id) && (!newestFetched || compareMessages(message, newestFetched) > 0)) {
                byId.set(message._id, applyMessageUpdates(message, state.messageUpdates));
              }
            }

            const nextCursor = cursor;
            return {
              outgoingMessages: clearConfirmedMessages(state.outgoingMessages, fetched),
              messages: {
                ...state.messages,
                [activeConversationId]: {
                  items: [...byId.values()].sort(compareMessages),
                  nextCursor,
                  hasMore: !!nextCursor,
                },
              },
            };
          });
        } catch (error) {
          console.error("Failed to catch up after reconnect", error);
        } finally {
          await Promise.all([conversationSync, activeConversationSync]);
        }
      },

      fetchMessages: async (conversationId) => {
        const generation = historyGeneration;
        const { activeConversationId, messages } = get();
        const { user } = useAuthStore.getState();
        const convoId = conversationId ?? activeConversationId;

        if (!convoId || !hasGroupAccess(convoId, get().conversations)) return;

        const current = messages[convoId];

        // null cursor means no more pages
        if (current?.nextCursor === null) return;

        const nextCursor = current?.nextCursor;

        set({ messageLoading: true });

        try {
          const { messages: fetched, cursor } =
            await chatService.fetchMessages(convoId, nextCursor);

          if (generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id ||
              !hasGroupAccess(convoId, get().conversations)) return;

          const processed = fetched.map((m) => ({
            ...m,
            isOwn: m.senderId === user?._id,
          }));

          set((state) => {
            const latest = state.messages[convoId];
            const prev = latest?.items ?? [];

            // Deduplicate to prevent double-appending in React Strict Mode
            const currentIds = new Set(prev.map(({ _id }) => _id));
            const newMessages = processed.filter(({ _id }) => !currentIds.has(_id))
              .map((message) => applyMessageUpdates(message, state.messageUpdates));

            const merged =
              prev.length > 0 ? [...newMessages, ...prev].sort(compareMessages) : newMessages;
            const updatedCursor = latest?.nextCursor !== current?.nextCursor ? latest?.nextCursor : cursor;

            return {
              outgoingMessages: clearConfirmedMessages(state.outgoingMessages, processed),
              messages: {
                ...state.messages,
                [convoId]: {
                  items: merged,
                  hasMore: !!updatedCursor,
                  nextCursor: updatedCursor,
                },
              },
            };
          });
        } catch (error) {
          console.error("Error when calling fetchMessages in store", error);
        } finally {
          if (generation === historyGeneration) set({ messageLoading: false });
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
        const { user } = useAuthStore.getState();
        const content = value.trim();
        if (!user || (!content && !file) || content.length > 2000) return;

        const pending: PendingMessage = {
          clientMessageId: crypto.randomUUID(),
          conversationId: conversation._id,
          type: conversation.type,
          senderId: user._id,
          content,
          replyToId,
          file,
          status: "sending",
        };
        set((state) => ({
          outgoingMessages: {
            ...state.outgoingMessages,
            [pending.clientMessageId]: pending,
          },
        }));
        void transmit(pending);
      },

      retryMessage: (clientMessageId) => {
        const pending = get().outgoingMessages[clientMessageId];
        if (pending?.status !== "failed") return;

        const attempt = {
          ...pending,
          status: "sending" as const,
          error: undefined,
          uploadProgress: undefined,
        };
        set((state) => ({
          outgoingMessages: {
            ...state.outgoingMessages,
            [clientMessageId]: attempt,
          },
        }));
        void transmit(attempt);
      },

      dismissFailedMessage: (clientMessageId) => {
        set((state) => {
          if (state.outgoingMessages[clientMessageId]?.status !== "failed")
            return state;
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
          const outgoingMessages = clearConfirmedMessages(state.outgoingMessages, [receivedMessage]);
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
      partialize: (state) => ({
        conversations: state.conversations.filter(filterValidConversations).slice(0, 25),
      }),
    }
  )
);
