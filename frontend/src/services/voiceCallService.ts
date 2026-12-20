import api from "@/lib/axios";

export type CallOutcome = "completed" | "missed" | "declined" | "cancelled" | "failed";

export type CallHistoryEntry = {
  id: string;
  direction: "incoming" | "outgoing";
  startedAt: string;
  endedAt: string;
  connectedAt?: string;
  outcome: CallOutcome;
  unread: boolean;
};

export type CallHistoryEvent = {
  id: string;
  conversationId: string;
  outcome: CallOutcome;
  calleeId: string;
};

export type CallHistoryPage = {
  calls: CallHistoryEntry[];
  nextCursor: string | null;
};

export const voiceCallService = {
  async history(conversationId: string, signal: AbortSignal, cursor?: string) {
    const { data } = await api.get<CallHistoryPage>(`/conversations/${conversationId}/calls`, {
      signal, params: cursor ? { cursor } : undefined,
    });
    return data;
  },
  async markSeen(conversationId: string, throughId: string) {
    await api.patch(`/conversations/${conversationId}/calls/seen`, { throughId });
  },
};
