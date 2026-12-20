import api from "@/lib/axios";
import type {
  MessageReport,
  ReportAction,
  ReportReason,
  ReportStatus,
} from "@/types/moderation";

export const moderationService = {
  async report(
    conversationId: string,
    messageId: string,
    reason: ReportReason,
    details: string,
  ) {
    const { data } = await api.post<{ reportId: string; created: boolean }>(
      `/conversations/${conversationId}/messages/${messageId}/reports`,
      { reason, details },
    );
    return data;
  },

  async list(status: ReportStatus, signal: AbortSignal, cursor?: string) {
    const { data } = await api.get<{
      reports: MessageReport[];
      nextCursor: string | null;
    }>("/moderation/reports", { params: { status, cursor }, signal });
    return data;
  },

  async decide(reportId: string, action: ReportAction, note: string) {
    await api.patch(`/moderation/reports/${reportId}`, { action, note });
  },
};
