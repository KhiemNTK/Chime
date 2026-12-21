import api from "@/lib/axios";
import type { ChannelSummary, ChannelVisibility } from "@/types/chat";

export type ChannelDirectory = { canManage: boolean; channels: ChannelSummary[] };

export const channelService = {
  async list(groupId: string, signal: AbortSignal) {
    const { data } = await api.get<ChannelDirectory>(`/conversations/${groupId}/channels`, { signal });
    return data;
  },
  async create(groupId: string, name: string, visibility: ChannelVisibility, memberIds: string[]) {
    const { data } = await api.post<{ channel: ChannelSummary }>(`/conversations/${groupId}/channels`, {
      name, visibility, ...(visibility === "private" ? { memberIds } : {}),
    });
    return data.channel;
  },
  async update(groupId: string, channelId: string, change: { action: "rename"; name: string } | { action: "set-members"; memberIds: string[] }) {
    const { data } = await api.patch<{ channel: ChannelSummary }>(`/conversations/${groupId}/channels/${channelId}`, change);
    return data.channel;
  },
};
