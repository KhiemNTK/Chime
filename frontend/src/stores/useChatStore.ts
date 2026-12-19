import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChatState } from "@/types/store";
import type { Message } from "@/types/chat";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "./useAuthStore";
import { appendMessage, deduplicateDirectConversations, filterValidConversations, updateMessageState } from "@/lib/chat.utils";

let conversationRequest: Promise<void> | undefined;
let refreshQueued = false;
let historyGeneration = 0;

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      conversations: [],
      messages: {},
      activeConversationId: null,
      convoLoading: false,
      messageLoading: false,

      setActiveConversation: (id) => set({ activeConversationId: id }),

      reset: () => {
        historyGeneration += 1;
        set({
          conversations: [],
          messages: {},
          activeConversationId: null,
          convoLoading: false,
          messageLoading: false,
        });
      },

      fetchConversations: (refreshAfterCurrent = false) => {
        if (conversationRequest) {
          refreshQueued ||= refreshAfterCurrent;
          return conversationRequest;
        }

        set({ convoLoading: get().conversations.length === 0 });
        conversationRequest = (async () => {
          do {
            refreshQueued = false;
            const userId = useAuthStore.getState().user?._id;
            const before = new Map(get().conversations.map((conversation) => [conversation._id, conversation]));
            try {
              const { conversations } = await chatService.fetchConversations();
              if (useAuthStore.getState().user?._id !== userId) {
                refreshQueued ||= !!useAuthStore.getState().user;
                continue;
              }

              const valid = deduplicateDirectConversations(conversations).filter(filterValidConversations);
              set((state) => {
                const current = new Map(state.conversations.map((conversation) => [conversation._id, conversation]));
                return {
                  conversations: valid.map((conversation) => {
                    const live = current.get(conversation._id);
                    if (live && live !== before.get(conversation._id) &&
                        (live.lastMessage?._id === conversation.lastMessage?._id ||
                          live.lastMessageAt > conversation.lastMessageAt)) return live;
                    return conversation;
                  }),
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

        const userId = useAuthStore.getState().user?._id;
        const lastCachedId = anchor.conversationId === activeConversationId
          ? anchor.lastMessageId
          : activePage?.items.at(-1)?._id;
        const fetched: Message[] = [];
        let cursor: string | null | undefined;
        let reachedCache = false;
        try {
          do {
            const page = await chatService.fetchMessages(activeConversationId, cursor ?? undefined);
            fetched.push(...page.messages);
            cursor = page.cursor;
            reachedCache = !!lastCachedId && page.messages.some((message) => message._id === lastCachedId);
          } while (cursor && lastCachedId && !reachedCache);

          if (generation !== historyGeneration || useAuthStore.getState().user?._id !== userId) return;
          set((state) => {
            const current = state.messages[activeConversationId];
            const byId = new Map<string, Message>(fetched.map((message) => [message._id, {
              ...message,
              isOwn: message.senderId === userId,
            }]));
            for (const message of current?.items ?? []) byId.set(message._id, message);

            const nextCursor = reachedCache ? current?.nextCursor : cursor;
            return {
              messages: {
                ...state.messages,
                [activeConversationId]: {
                  items: [...byId.values()].sort((a, b) => a._id.localeCompare(b._id)),
                  nextCursor,
                  hasMore: !!nextCursor,
                },
              },
            };
          });
        } catch (error) {
          console.error("Failed to catch up after reconnect", error);
        } finally {
          await conversationSync;
        }
      },

      fetchMessages: async (conversationId) => {
        const generation = historyGeneration;
        const { activeConversationId, messages } = get();
        const { user } = useAuthStore.getState();
        const convoId = conversationId ?? activeConversationId;

        if (!convoId) return;

        const current = messages[convoId];

        // null cursor means no more pages
        if (current?.nextCursor === null) return;

        const nextCursor = current?.nextCursor;

        set({ messageLoading: true });

        try {
          const { messages: fetched, cursor } =
            await chatService.fetchMessages(convoId, nextCursor);

          if (generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id) return;

          const processed = fetched.map((m) => ({
            ...m,
            isOwn: m.senderId === user?._id,
          }));

          set((state) => {
            const latest = state.messages[convoId];
            const prev = latest?.items ?? [];

            // Deduplicate to prevent double-appending in React Strict Mode
            const newMessages = processed.filter(
              (p) => !prev.some((pr) => pr._id === p._id)
            );

            const merged =
              prev.length > 0 ? [...newMessages, ...prev] : newMessages;
            const updatedCursor = latest?.nextCursor !== current?.nextCursor ? latest?.nextCursor : cursor;

            return {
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

      sendDirectMessage: async (recipientId, content, imgUrl) => {
        const { activeConversationId } = get();
        const { user } = useAuthStore.getState();

        if (!user) return;

        const savedMessage = await chatService.sendDirectMessage(
          recipientId, content, imgUrl, activeConversationId ?? undefined,
        );
        set((state) => updateMessageState(state, savedMessage, savedMessage.conversationId, user));
      },

      sendGroupMessage: async (conversationId, content, imgUrl) => {
        const { user } = useAuthStore.getState();

        if (!user) return;

        const savedMessage = await chatService.sendGroupMessage(conversationId, content, imgUrl);
        set((state) => updateMessageState(state, savedMessage, conversationId, user));
      },

      addMessage: async (message) => {
        const generation = historyGeneration;
        const { user } = useAuthStore.getState();
        const convoId = message.conversationId;
        const { messages, fetchMessages } = get();
        if (!messages[convoId]) await fetchMessages(convoId);
        if (generation !== historyGeneration || useAuthStore.getState().user?._id !== user?._id) return;

        const receivedMessage = { ...message, isOwn: message.senderId === user?._id };
        set((state) => {
          const updated = appendMessage(state.messages, convoId, receivedMessage);
          return updated === state.messages ? state : { messages: updated };
        });
      },

      updateConversation: (conversation) => {
        set((state) => ({
          conversations: state.conversations.map((current) => {
            if (current._id !== conversation._id ||
                (conversation.lastMessageAt && current.lastMessageAt > conversation.lastMessageAt)) {
              return current;
            }
            return { ...current, ...conversation };
          }),
        }));
      },

      addConvo: (convo) => {
        set((state) => {
          const exists = state.conversations.some(
            (c) => c._id?.toString() === convo._id?.toString()
          );

          return {
            conversations: exists
              ? state.conversations
              : [convo, ...state.conversations],
            activeConversationId: convo._id,
          };
        });
      }
    }),
    {
      name: "chat-storage",
      partialize: (state) => ({
        conversations: state.conversations.filter(filterValidConversations),
      }),
    }
  )
);
