import api from "@/lib/axios";
import type { Conversation, ConversationResponse, Message, ReadReceipt } from "@/types/chat";

interface FetchMessageProps {
  messages: Message[];
  cursor: string | null;
}

const pageLimit = 50;

export const chatService = {
    async fetchConversations(cursor?: string): Promise<ConversationResponse> {
        const res = await api.get("/conversations", { params: { cursor } });
        return res.data;
    },

    async fetchConversation(id: string): Promise<Conversation> {
        const res = await api.get<{ conversation: Conversation }>(`/conversations/${id}`);
        return res.data.conversation;
    },
    
    async fetchMessages(id: string, cursor?: string): Promise<FetchMessageProps> {
        const res = await api.get(`/conversations/${id}/messages`, {
            params: { limit: pageLimit, cursor },
        });

        return { messages: res.data.messages, cursor: res.data.nextCursor };
    },

    async markAsSeen(conversationId: string, lastMessageId: string) {
    const res = await api.patch<ReadReceipt | { message: string }>(
      `/conversations/${conversationId}/seen`,
      { lastMessageId },
    );
    return "lastMessageId" in res.data ? res.data : null;
  },

  async sendDirectMessage(
    recipientId: string,
    content: string = "",
    imgUrl?: string,
    conversationId?: string
  ) {
    const res = await api.post("/messages/direct", {
      recipientId,
      content,
      imgUrl,
      conversationId,
    });

    return res.data.message;
  },

  async sendGroupMessage(
    conversationId: string,
    content: string = "",
    imgUrl?: string
  ) {
    const res = await api.post("/messages/group", {
      conversationId,
      content,
      imgUrl,
    });
    return res.data.message;
  },
}
