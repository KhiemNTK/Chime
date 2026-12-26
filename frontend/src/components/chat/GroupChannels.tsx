import { useConversationPermissions } from "@/hooks/useConversationPermissions";
import { Hash, LockKeyhole, Pencil, Plus, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { channelService, type ChannelDirectory } from "@/services/channelService";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import { useSocketStore } from "@/stores/useSocketStore";
import type { ChannelSummary, Conversation, ReadReceipt } from "@/types/chat";
import ChannelEditor, { type ChannelEdit } from "./ChannelEditor";

function withLiveCount(channel: ChannelSummary, live?: Pick<ChannelSummary, "messageSequence" | "unreadCount">) {
  if (!live || live.messageSequence < channel.messageSequence) return channel;
  if (live.messageSequence > channel.messageSequence) return { ...channel, ...live };
  return { ...channel, unreadCount: Math.min(live.unreadCount, channel.unreadCount) };
}

export default function GroupChannels({ conversation }: { conversation: Conversation }) {
  const permissions = useConversationPermissions();
  const groupId = conversation.channel?.groupId ?? conversation._id;
  const userId = useAuthStore((state) => state.user?._id);
  const accessToken = useAuthStore((state) => state.accessToken);
  const socket = useSocketStore((state) => state.socket);
  const generalUnread = useChatStore((state) =>
    userId ? state.conversations.find(({ _id }) => _id === groupId)?.unreadCounts?.[userId] ?? 0 : 0,
  );
  const [directory, setDirectory] = useState<ChannelDirectory>();
  const [error, setError] = useState(false);
  const [edit, setEdit] = useState<ChannelEdit>();
  const pending = useRef<AbortController | null>(null);
  const selection = useRef<AbortController | null>(null);
  const live = useRef(new Map<string, Pick<ChannelSummary, "messageSequence" | "unreadCount">>());

  const load = useCallback(() => {
    if (!accessToken) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    void channelService.list(groupId, request.signal).then((data) => {
      if (request.signal.aborted) return;
      const ids = new Set(data.channels.map(({ id }) => id));
      for (const id of live.current.keys()) if (!ids.has(id)) live.current.delete(id);
      setDirectory({ ...data, channels: data.channels.map((channel) => withLiveCount(channel, live.current.get(channel.id))) });
      setError(false);
    }).catch(() => {
      if (!request.signal.aborted) setError(true);
    });
  }, [accessToken, groupId]);

  useEffect(() => {
    load();
    const updateCount = (id: string, messageSequence: number, unreadCount: number) => {
      const prior = live.current.get(id);
      if (prior && (prior.messageSequence > messageSequence ||
        (prior.messageSequence === messageSequence && prior.unreadCount <= unreadCount))) return;
      const count = { messageSequence, unreadCount };
      live.current.set(id, count);
      setDirectory((previous) => previous && ({
        ...previous, channels: previous.channels.map((channel) => channel.id === id ? withLiveCount(channel, count) : channel),
      }));
    };
    const onNew = ({ conversation: item, unreadCounts }: {
      conversation: { _id: string; channelGroupId?: string; messageSequence?: number };
      unreadCounts: Record<string, number>;
    }) => {
      if (userId && item.channelGroupId === groupId && item.messageSequence !== undefined) {
        updateCount(item._id, item.messageSequence, unreadCounts[userId] ?? 0);
      }
    };
    const onRead = (receipt: ReadReceipt) => {
      if (userId && receipt.channelGroupId === groupId && receipt.messageSequence !== undefined && receipt.seenBy.includes(userId)) {
        updateCount(receipt.conversationId, receipt.messageSequence, 0);
      }
    };
    const onDirectory = (change: { groupId: string }) => {
      if (change.groupId !== groupId) return;
      live.current.clear();
      load();
    };
    const onReady = () => {
      live.current.clear();
      load();
    };
    const onGroup = (change: { conversationId: string }) => {
      if (change.conversationId === groupId) load();
    };
    const onSyncState = (event: Event) => {
      if (event instanceof CustomEvent && [groupId, conversation._id].includes(event.detail)) load();
    };
    window.addEventListener("chime-sync-state-changed", onSyncState);
    socket?.on("new-message", onNew).on("read-message", onRead).on("channels-changed", onDirectory)
      .on("group-updated", onGroup).on("chat-ready", onReady);
    return () => {
      pending.current?.abort();
      window.removeEventListener("chime-sync-state-changed", onSyncState);
      selection.current?.abort();
      socket?.off("new-message", onNew).off("read-message", onRead).off("channels-changed", onDirectory)
        .off("group-updated", onGroup).off("chat-ready", onReady);
    };
  }, [conversation._id, groupId, load, socket, userId]);

  const choose = async (id: string) => {
    if (id === conversation._id) return;
    selection.current?.abort();
    const request = new AbortController();
    selection.current = request;
    try {
      const next = await chatService.fetchConversation(id, request.signal);
      if (!request.signal.aborted) useChatStore.getState().openConversation(next);
    } catch {
      if (!request.signal.aborted) {
        toast.error("This channel is unavailable.");
        load();
      }
    }
  };

  const selected = directory?.channels.find(({ id }) => id === conversation._id);
  const entries = [
    { id: groupId, name: "General", unreadCount: generalUnread, visibility: "group" },
    ...(directory?.channels ?? []),
  ];

  return (
    <div className="flex items-center gap-2 border-b bg-background px-3 py-2">
      <nav aria-label="Group channels" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-1">
        {entries.map(({ id, name, visibility, unreadCount }) => {
          const active = id === conversation._id;
          const Icon = visibility === "private" ? LockKeyhole : Hash;
          return (
            <Button key={id} variant="ghost" size="sm" aria-current={active ? "page" : undefined}
              className={cn("shrink-0 gap-1.5", active && "bg-accent text-accent-foreground")}
              onClick={() => void choose(id)} disabled={!accessToken && !active}>
              <Icon aria-hidden="true" />
              <span className="max-w-40 truncate">{name}</span>
              {unreadCount > 0 && (
                <span aria-label={`${unreadCount} unread`} className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
            </Button>
          );
        })}
        {error && <Button variant="ghost" size="sm" onClick={load}>Retry channels</Button>}
      </nav>
      {accessToken && directory?.canManage && (permissions.createChannel || permissions.renameChannel) && (
        <div className="flex shrink-0 items-center">
          {selected && permissions.renameChannel && (
            <Button variant="ghost" size="icon" aria-label="Rename channel" title="Rename channel"
              onClick={() => setEdit({ mode: "rename", channel: selected })}><Pencil /></Button>
          )}
          {selected?.visibility === "private" && permissions.manageChannelMembers && (
            <Button variant="ghost" size="icon" aria-label="Manage channel members" title="Manage channel members"
              onClick={() => setEdit({ mode: "members", channel: selected })}><Users /></Button>
          )}
          {permissions.createChannel && <Button variant="ghost" size="icon" aria-label="Create channel" title="Create channel"
            onClick={() => setEdit({ mode: "create" })}><Plus /></Button>}
        </div>
      )}
      {edit && (
        <ChannelEditor groupId={groupId} edit={edit} onClose={() => setEdit(undefined)}
          onSaved={(channel, created) => {
            setEdit(undefined);
            load();
            if (created) void choose(channel.id);
          }} />
      )}
    </div>
  );
}
