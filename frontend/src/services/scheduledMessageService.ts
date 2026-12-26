import api from "@/lib/axios";

const schedulePath = (conversationId: string) =>
  `/conversations/${conversationId}/scheduled-messages`;
export type ScheduleView = "pending" | "history";
type ScheduleStatus = "pending" | "sent" | "cancelled" | "failed";
type FailureReason =
  | "conversation-unavailable"
  | "reply-unavailable"
  | "delivery-failed";

export type ScheduledMessage = {
  id: string;
  content: string | null;
  sendAt: string;
  status: ScheduleStatus;
  completedAt: string | null;
  messageId: string | null;
  failureReason: FailureReason | null;
};

export type ScheduledMessagePage = {
  items: ScheduledMessage[];
  nextCursor: string | null;
};
type ScheduleInput = {
  content: string;
  sendAt: string;
  clientRequestId: string;
  replyToId?: string;
};

export const scheduledMessageService = {
  async list(
    conversationId: string,
    view: ScheduleView,
    cursor: string | undefined,
    signal: AbortSignal,
  ) {
    const { data } = await api.get<ScheduledMessagePage>(
      schedulePath(conversationId),
      {
        params: { view, cursor },
        signal,
        timeout: 8000,
      },
    );
    return data;
  },
  async create(
    conversationId: string,
    input: ScheduleInput,
    signal: AbortSignal,
  ) {
    const { data } = await api.post<{ item: ScheduledMessage }>(
      schedulePath(conversationId),
      input,
      {
        signal,
        timeout: 8000,
      },
    );
    return data.item;
  },
  async cancel(conversationId: string, id: string, signal: AbortSignal) {
    await api.delete(`${schedulePath(conversationId)}/${id}`, {
      signal,
      timeout: 8000,
    });
  },
};
