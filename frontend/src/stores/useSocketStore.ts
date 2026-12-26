import { receiveMessages, flushMessageReceipts } from "@/lib/messageReceipts";
import { useMessageReceiptStore } from "@/stores/useMessageReceiptStore";
import type { MessageReceiptsChanged } from "@/types/chat";
import { create } from "zustand";
import { io, type Socket } from "socket.io-client";
import { useAuthStore } from "./useAuthStore";
import { authService } from "@/services/authService";
import type { SocketState } from "@/types/store";
import { canReceiveConversation, syncMessageOutbox, useChatStore } from "./useChatStore";
import { bindVoiceCalls } from "./useVoiceCallStore";
import type { Conversation, GroupChange, Message, ReadReceipt } from "@/types/chat";

const baseURL = import.meta.env.VITE_SOCKET_URL;

export const useSocketStore = create<SocketState>((set, get) => ({
  socket: null,
  onlineUsers: new Set(),
  connectSocket: () => {
    const existingSocket = get().socket;

    if (existingSocket) return; // prevent multiple sockets

    const socket: Socket = io(baseURL, {
      auth: (callback) => callback({ token: useAuthStore.getState().accessToken }),
      transports: ["websocket"],
      autoConnect: false,
    });

    set({ socket });
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingSync = new Set<string>();
    const scheduleSync = (id: string) => {
      if (get().socket !== socket) return;
      const state = useChatStore.getState();
      if (!state.messages[id] && state.activeConversationId !== id) return;
      pendingSync.add(id);
      if (syncTimer) return;
      syncTimer = setTimeout(() => {
        syncTimer = undefined;
        const ids = [...pendingSync];
        pendingSync.clear();
        for (const id of ids) void useChatStore.getState().syncConversation(id);
      }, 750);
    };
    socket.on("chat-ready", () => {
      void flushMessageReceipts();
      const current = useAuthStore.getState();
      const token = current.accessToken;
      if (token) void authService.fetchMe(token).then((user) => {
        if (get().socket === socket && useAuthStore.getState().accessToken === token) {
          useAuthStore.setState({ user });
        }
      }).catch(() => {});
      void useChatStore.getState().syncAfterConnect().then(() => {
        if (get().socket === socket) void syncMessageOutbox(true);
      });
    });

    const refreshSocketSession = () => {
      if (get().socket !== socket) return;
      void useAuthStore.getState().refresh().catch(() => {});
    };
    socket.on("disconnect", (reason) => {
      clearTimeout(syncTimer);
      syncTimer = undefined;
      pendingSync.clear();
      set({ onlineUsers: new Set() });
      if (reason === "io server disconnect") refreshSocketSession();
    });
    socket.on("connect_error", (error) => {
      if (error.message === "Authentication required") refreshSocketSession();
    });

    // online users
    socket.on("online-users", (userIds: string[]) => {
      const online = get().onlineUsers;
      if (online.size !== userIds.length || userIds.some((id) => !online.has(id))) {
        set({ onlineUsers: new Set(userIds) });
      }
    });
    socket.on("presence-changed", ({ userId, online }: { userId: string; online: boolean }) => {
      set((state) => {
        if (state.onlineUsers.has(userId) === online) return state;
        const onlineUsers = new Set(state.onlineUsers);
        if (online) onlineUsers.add(userId);
        else onlineUsers.delete(userId);
        return { onlineUsers };
      });
    });

    // new message
    socket.on("new-message", ({ message, conversation: { channelGroupId, ...conversation }, unreadCounts }: {
      message: Message;
      conversation: Pick<Conversation, "_id" | "lastMessage" | "lastMessageAt" | "messageSequence" | "seenBy"> & { channelGroupId?: string };
      unreadCounts: Conversation["unreadCounts"];
    }) => {
      const { activeConversationId, conversations, messages, outgoingMessages, addMessage, updateConversation, fetchConversation } =
        useChatStore.getState();
      if (get().socket !== socket) return;
      receiveMessages([message], useAuthStore.getState().user?._id);
      scheduleSync(conversation._id);
      if (conversations.some(({ _id }) => _id === conversation._id)) {
        updateConversation({ ...conversation, unreadCounts });
      } else if (!channelGroupId) {
        void fetchConversation(conversation._id).then(() => {
          if (get().socket === socket) updateConversation({ ...conversation, unreadCounts });
        });
      }
      if (activeConversationId === conversation._id || messages[conversation._id] ||
          (message.clientMessageId && outgoingMessages[message.clientMessageId])) {
        void addMessage(message);
      }
    });

    socket.on("message-receipts", (event: MessageReceiptsChanged) => {
      if (get().socket === socket && canReceiveConversation(event.conversationId)) {
        useMessageReceiptStore.getState().apply(event.receipts, event.conversationId);
        scheduleSync(event.conversationId);
      }
    });

    socket.on("read-message", (receipt: ReadReceipt) => {
      useChatStore.getState().applyReadReceipt(receipt);
      scheduleSync(receipt.conversationId);
    });

    socket.on("message-updated", ({ message }: { message: Message }) => {
      useChatStore.getState().applyMessageUpdate(message);
      scheduleSync(message.conversationId);
    });

    socket.on("conversation-created", ({ conversationId }: { conversationId: string }) => {
      const { conversations, fetchConversation } = useChatStore.getState();
      if (!conversations.some(({ _id }) => _id === conversationId)) {
        void fetchConversation(conversationId);
      }
    });

    socket.on("group-updated", (change: GroupChange) => {
      scheduleSync(change.conversationId);
      const { conversations, refreshGroup } = useChatStore.getState();
      if (!change.groupId || conversations.some(({ _id }) => _id === change.conversationId)) void refreshGroup(change);
    });

    socket.on("group-access-revoked", (change: GroupChange) => {
      useChatStore.getState().removeGroupAccess(change);
    });
    bindVoiceCalls(socket);
    socket.connect();
  },

  disconnectSocket: () => {
    const socket = get().socket;
    if (socket) {
      socket.disconnect();
      set({ socket: null, onlineUsers: new Set() });
    }
  },
}));
