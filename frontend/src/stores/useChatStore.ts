import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChatState } from "@/types/store";
import { useSocketStore } from "./useSocketStore";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "./useAuthStore";
import { appendMessage, deduplicateDirectConversations, filterValidConversations, updateMessageState } from "@/lib/chat.utils";


export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      conversations: [],
      messages: {},
      activeConversationId: null,
      convoLoading: false,
      messageLoading: false,

      setActiveConversation: (id) => set({ activeConversationId: id }),

      reset: () =>
        set({
          conversations: [],
          messages: {},
          activeConversationId: null,
          convoLoading: false,
          messageLoading: false,
        }),

      fetchConversations: async () => {
        if (get().convoLoading) return;

        try {
          set({ convoLoading: true });
          const { conversations } = await chatService.fetchConversations();
          const deduped = deduplicateDirectConversations(conversations);
          const validConvos = deduped.filter(filterValidConversations);
          set({
            conversations: validConvos,
            convoLoading: false
          });

          const socket = useSocketStore.getState().socket;
          if (socket) {
            validConvos.forEach((c) => {
              socket.emit("join-conversation", c._id);
            });
          }
        } catch (error) {
          console.error("Failed to fetch conversations", error);
          set({ convoLoading: false });
        }
      },

      fetchMessages: async (conversationId) => {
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

          const processed = fetched.map((m) => ({
            ...m,
            isOwn: m.senderId === user?._id,
          }));

          set((state) => {
            const prev = state.messages[convoId]?.items ?? [];

            // Deduplicate to prevent double-appending in React Strict Mode
            const newMessages = processed.filter(
              (p) => !prev.some((pr) => pr._id === p._id)
            );

            const merged =
              prev.length > 0 ? [...newMessages, ...prev] : newMessages;

            return {
              messages: {
                ...state.messages,
                [convoId]: {
                  items: merged,
                  hasMore: !!cursor,
                  nextCursor: cursor ?? null,
                },
              },
            };
          });
        } catch (error) {
          console.error("Error when calling fetchMessages in store", error);
        } finally {
          set({ messageLoading: false });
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

        try {
          const savedMessage = await chatService.sendDirectMessage(
            recipientId,
            content,
            imgUrl,
            activeConversationId || undefined
          );

          const convoId = activeConversationId ?? savedMessage.conversationId;
          if (!convoId) return;

          set((state) => updateMessageState(state, savedMessage, convoId, user));
        } catch (error) {
          console.error("Error when calling sendDirectMessage in store", error);
        }
      },

      sendGroupMessage: async (conversationId, content, imgUrl) => {
        const { user } = useAuthStore.getState();

        if (!user) return;

        try {
          const savedMessage = await chatService.sendGroupMessage(
            conversationId,
            content,
            imgUrl
          );

          set((state) => updateMessageState(state, savedMessage, conversationId, user));
        } catch (error) {
          console.error("Error when calling sendGroupMessage in store", error);
        }
      },

      addMessage: async (message) => {
        const { user } = useAuthStore.getState();
        const convoId = message.conversationId;
        const { messages, fetchMessages } = get();
        if (!messages[convoId]) await fetchMessages(convoId);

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
