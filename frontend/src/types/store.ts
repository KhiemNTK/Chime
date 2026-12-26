import type { Conversation, GroupChange, Message, MessageContext, PendingMessage, ReadReceipt } from "./chat";
import type { User } from "./user";
import type { Socket } from "socket.io-client";
export interface AuthState {
  accessToken: string | null;
  user: User | null;
  loading: boolean;

  offlineSession: boolean;
  clearState: () => void;
  signUp: (
    username: string,
    password: string,
    firstName: string,
    lastName: string,
    email: string,
  ) => Promise<void>;

  signIn: (username: string, password: string) => Promise<void>;

  signOut: () => Promise<void>;

  refresh: () => Promise<void>;
}

export interface ThemeState {
  isDark: boolean;
  toggleTheme: () => void;
  setTheme: (isDark: boolean) => void;
}

export interface ChatState {
  conversations: Conversation[];
  messages: Record<
    string,
    {
      items: Message[];
      hasMore: boolean; //infinite-scroll
      nextCursor?: string | null; //partition
    }
  >;
  activeConversationId: string | null;
  initialMessageContext?: { conversationId: string; context: MessageContext };
  outgoingMessages: Record<string, PendingMessage>;
  messageUpdates: Record<string, Message>;
  convoLoading: boolean;
  nextConversationCursor: string | null;
  conversationPageLoading: boolean;
  conversationPageError: boolean;
  messageLoading: boolean;
  syncStatus: "idle" | "syncing" | "offline" | "error";
  reset: () => void;

  setActiveConversation: (id: string | null) => void;
  openConversation: (conversation: Conversation, context?: MessageContext) => void;
  fetchConversations: (refreshAfterCurrent?: boolean) => Promise<void>;
  fetchConversation: (id: string) => Promise<void>;
  refreshGroup: (change: GroupChange) => Promise<void>;
  removeGroupAccess: (change: GroupChange) => void;
  loadMoreConversations: () => Promise<void>;
  fetchMessages: (conversationId?: string) => Promise<void>;
  syncAfterConnect: () => Promise<void>;
  syncConversation: (id: string) => Promise<void>;
  markAsSeen: (conversationId: string, lastMessageId: string) => Promise<void>;
  applyReadReceipt: (receipt: ReadReceipt) => void;
  queueMessage: (conversation: Conversation, content: string, file?: File, replyToId?: string) => boolean;
  retryMessage: (clientMessageId: string) => void;
  dismissFailedMessage: (clientMessageId: string) => void;
  addMessage: (message: Message) => Promise<void>;
  applyMessageUpdate: (message: Message) => void;
  updateConversation: (conversation: Partial<Conversation>) => void;
}

export interface SocketState {
  socket: Socket | null;
  onlineUsers: ReadonlySet<string>;
  connectSocket: () => void;
  disconnectSocket: () => void;
}
