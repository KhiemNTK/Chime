import { receiveMessages } from "@/lib/messageReceipts";
import { useAuthStore } from "@/stores/useAuthStore";
import api from "@/lib/axios";
import axios from "axios";
import type {
  Conversation,
  ConversationSyncPage,
  ConversationResponse,
  GroupAction,
  GroupChange,
  GroupMessageSearchFilters,
  GroupMessageSearchPage,
  Message,
  MessageContext,
  MessageSearchPage,
  PendingMessage,
  ReadReceipt,
} from "@/types/chat";

const pageLimit = 50;

export const chatService = {
  async syncConversation(id: string, cursor?: string, signal?: AbortSignal) {
    const { data } = await api.get<ConversationSyncPage>(`/conversations/${id}/sync`, {
      params: { cursor }, signal, timeout: 12_000,
    });
    return data;
  },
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

  async fetchConversation(id: string, signal?: AbortSignal) {
    const res = await api.get<{ conversation: Conversation }>(
      `/conversations/${id}`,
      { signal },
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

  async fetchMessages(id: string, cursor?: string, direction: 'older' | 'newer' = 'older', signal?: AbortSignal) {
    const userId = useAuthStore.getState().user?._id;
    const res = await api.get<{
      messages: Message[];
      nextCursor: string | null;
    }>(`/conversations/${id}/messages`, {
      params: { limit: pageLimit, cursor, direction }, signal, timeout: 12_000,
    });
    receiveMessages(res.data.messages, userId);
    return { messages: res.data.messages, cursor: res.data.nextCursor };
  },

  async searchMessages(id: string, q: string, cursor: string | undefined, signal: AbortSignal) {
    const userId = useAuthStore.getState().user?._id;
    const { data } = await api.get<MessageSearchPage>(`/conversations/${id}/messages/search`, {
      params: { q, cursor },
      signal,
    });
    receiveMessages(data.messages, userId);
    return data;
  },

  async searchGroupMessages(groupId: string, filters: GroupMessageSearchFilters, cursor: string | undefined, signal: AbortSignal) {
    const { data } = await api.get<GroupMessageSearchPage>(`/conversations/${groupId}/channels/search`, {
      params: { ...filters, cursor },
      signal,
      timeout: 8000,
    });
    return data;
  },

  async fetchMessageContext(id: string, messageId: string, signal: AbortSignal) {
    const userId = useAuthStore.getState().user?._id;
    const { data } = await api.get<MessageContext>(
      `/conversations/${id}/messages/${messageId}/context`,
      { signal },
    );
    receiveMessages(data.messages, userId);
    return data;
  },

  async markAsSeen(conversationId: string, lastMessageId: string) {
    const res = await api.patch<ReadReceipt | { message: string }>(
      `/conversations/${conversationId}/seen`,
      { lastMessageId },
    );
    return "lastMessageId" in res.data ? res.data : null;
  },

  async uploadAttachment(conversationId: string, clientMessageId: string, file: File, onProgress: (progress: number) => void) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const checksum = btoa(String.fromCharCode(...digest));
    const { data } = await api.post<{ attachmentId: string; url: string; fields: Record<string, string> }>(
      `/conversations/${conversationId}/attachments`,
      { name: file.name, size: file.size, checksum, clientMessageId },
      { timeout: 12_000 },
    );
    const form = new FormData();
    for (const [key, value] of Object.entries(data.fields)) form.append(key, value);
    form.append("file", file);
    await axios.post(data.url, form, {
      timeout: 120_000,
      onUploadProgress: ({ progress }) => {
        if (progress !== undefined) onProgress(Math.round(progress * 100));
      },
    });
    return data.attachmentId;
  },

  async getAttachmentUrl(conversationId: string, messageId: string, disposition: "preview" | "download", signal?: AbortSignal) {
    const { data } = await api.get<{ url: string }>(
      `/conversations/${conversationId}/messages/${messageId}/attachment`,
      { params: { disposition }, timeout: 12_000, signal },
    );
    return data.url;
  },

  async sendMessage({
    type,
    conversationId,
    content,
    clientMessageId,
    attachmentId,
    replyToId,
    sharedPostId,
  }: Pick<PendingMessage, "type" | "conversationId" | "content" | "clientMessageId" | "attachmentId" | "replyToId" | "sharedPostId">) {
    const res = await api.post<{ message: Message }>(
      `/messages/${type}`,
      { conversationId, content, clientMessageId, attachmentId, replyToId, sharedPostId },
      { timeout: 12_000 },
    );
    return { message: res.data.message, replayed: res.status === 200 };
  },

  async updateMessage(message: Message, content?: string) {
    const path = `/conversations/${message.conversationId}/messages/${message._id}`;
    const revision = message.revision ?? 0;
    const response = content === undefined
      ? await api.delete<{ message: Message }>(path, { data: { revision } })
      : await api.patch<{ message: Message }>(path, { content, revision });
    return response.data.message;
  },
};
