import type { Conversation, Message, ReadReceipt } from "./chat";
import type { User } from "./user";
import type { Socket } from "socket.io-client";
export interface AuthState {
  accessToken: string | null;
  user: User | null;
  loading: boolean;

  setAccessToken: (accessToken: string) => void;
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

  fetchMe: () => Promise<void>;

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
  convoLoading: boolean;
  nextConversationCursor: string | null;
  conversationPageLoading: boolean;
  conversationPageError: boolean;
  messageLoading: boolean;
  reset: () => void;

  setActiveConversation: (id: string | null) => void;
  fetchConversations: (refreshAfterCurrent?: boolean) => Promise<void>;
  fetchConversation: (id: string) => Promise<void>;
  loadMoreConversations: () => Promise<void>;
  fetchMessages: (conversationId?: string) => Promise<void>;
  syncAfterConnect: (anchor: { conversationId: string | null; lastMessageId?: string }) => Promise<void>;
  markAsSeen: (conversationId: string, lastMessageId: string) => Promise<void>;
  applyReadReceipt: (receipt: ReadReceipt) => void;
  sendDirectMessage: (recipientId: string, content: string, imgUrl?: string) => Promise<void>;
  sendGroupMessage: (conversationId: string, content: string, imgUrl?: string) => Promise<void>;
  addMessage: (message: Message) => Promise<void>;
  updateConversation: (conversation: Partial<Conversation>) => void;
}

export interface SocketState {
  socket: Socket | null;
  onlineUsers: ReadonlySet<string>;
  connectSocket: () => void;
  disconnectSocket: () => void;
}
