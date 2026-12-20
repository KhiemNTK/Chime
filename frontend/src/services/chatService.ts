import api from "@/lib/axios";
import type {
  Conversation,
  ConversationResponse,
  GroupAction,
  GroupChange,
  Message,
  MessageContext,
  MessageSearchPage,
  PendingMessage,
  ReadReceipt,
} from "@/types/chat";

const pageLimit = 50;

export const chatService = {
  async createConversation(
    type: Conversation["type"],
    memberIds: string[],
    name?: string,
  ) {
    const res = await api.post<{ conversation: Conversation }>(
      "/conversations",
      { type, memberIds, name },
    );
    return res.data.conversation;
  },

  async fetchConversations(cursor?: string): Promise<ConversationResponse> {
    const res = await api.get<ConversationResponse>("/conversations", {
      params: { cursor },
    });
    return res.data;
  },

  async fetchConversation(id: string) {
    const res = await api.get<{ conversation: Conversation }>(
      `/conversations/${id}`,
    );
    return res.data.conversation;
  },

  async manageGroup(id: string, action: GroupAction) {
    const { data } = await api.patch<GroupChange & { left: boolean }>(
      `/conversations/${id}/group`,
      action,
    );
    return data;
  },

  async fetchMessages(id: string, cursor?: string) {
    const res = await api.get<{
      messages: Message[];
      nextCursor: string | null;
    }>(`/conversations/${id}/messages`, {
      params: { limit: pageLimit, cursor },
    });
    return { messages: res.data.messages, cursor: res.data.nextCursor };
  },

  async searchMessages(id: string, q: string, cursor: string | undefined, signal: AbortSignal) {
    const { data } = await api.get<MessageSearchPage>(`/conversations/${id}/messages/search`, {
      params: { q, cursor },
      signal,
    });
    return data;
  },

  async fetchMessageContext(id: string, messageId: string, signal: AbortSignal) {
    const { data } = await api.get<MessageContext>(
      `/conversations/${id}/messages/${messageId}/context`,
      { signal },
    );
    return data;
  },

  async markAsSeen(conversationId: string, lastMessageId: string) {
    const res = await api.patch<ReadReceipt | { message: string }>(
      `/conversations/${conversationId}/seen`,
      { lastMessageId },
    );
    return "lastMessageId" in res.data ? res.data : null;
  },

  async sendMessage({
    type,
    conversationId,
    content,
    clientMessageId,
  }: PendingMessage) {
    const res = await api.post<{ message: Message }>(
      `/messages/${type}`,
      { conversationId, content, clientMessageId },
      { timeout: 12_000 },
    );
    return { message: res.data.message, replayed: res.status === 200 };
  },
};
