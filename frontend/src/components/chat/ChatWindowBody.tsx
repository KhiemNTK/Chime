import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import type { HistoryDirection, Message } from "@/types/chat";
import VirtualMessageList from "./VirtualMessageList";
import ChatWelcomeScreen from "./ChatWelcomeScreen";

export default function ChatWindowBody({
  onReply,
  onOpenContext,
}: {
  onReply: (message: Message) => void;
  onOpenContext: (id: string) => void;
}) {
  const userId = useAuthStore((state) => state.user?._id);
  const offline = useAuthStore((state) => state.offlineSession);
  const {
    id,
    conversation,
    page,
    outgoing,
    fetchMessages,
    retryMessage,
    dismissFailedMessage,
  } = useChatStore(
    useShallow((state) => ({
      id: state.activeConversationId,
      conversation: state.conversations.find(
        ({ _id }) => _id === state.activeConversationId,
      ),
      page: state.activeConversationId
        ? state.messages[state.activeConversationId]
        : undefined,
      outgoing: state.outgoingMessages,
      fetchMessages: state.fetchMessages,
      retryMessage: state.retryMessage,
      dismissFailedMessage: state.dismissFailedMessage,
    })),
  );
  const pending = useMemo(
    () =>
      Object.values(outgoing)
        .filter((item) => item.conversationId === id)
        .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0)),
    [outgoing, id],
  );
  const load = useCallback(
    (direction: HistoryDirection) => fetchMessages(id ?? undefined, direction),
    [fetchMessages, id],
  );
  if (!conversation) return <ChatWelcomeScreen />;
  if (!page?.items.length && !pending.length)
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        {offline ? "No cached messages on this device." : "No messages yet."}
      </div>
    );
  return (
    <VirtualMessageList
      key={conversation._id}
      conversation={conversation}
      messages={page?.items ?? []}
      positionKey={`${userId}:${conversation._id}:chat`}
      pending={pending}
      hasOlder={page?.hasMore}
      hasNewer={!!page?.newerCursor}
      loading={page?.loading}
      error={page?.error}
      offline={offline}
      onLoad={load}
      onReply={onReply}
      onOpenContext={onOpenContext}
      onRetry={retryMessage}
      onDismiss={dismissFailedMessage}
    />
  );
}
