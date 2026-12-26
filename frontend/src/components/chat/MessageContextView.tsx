import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { isAxiosError } from "axios";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import { applyMessageUpdates } from "@/lib/chat.utils";
import { mergeHistoryPage } from "@/lib/messageWindow";
import { chatService } from "@/services/chatService";
import type {
  Conversation,
  HistoryDirection,
  Message,
  MessageContext,
  MessageWindow,
} from "@/types/chat";
import VirtualMessageList from "./VirtualMessageList";

export default function MessageContextView({
  conversation,
  context,
  onBack,
  onReply,
  onOpenContext,
}: {
  conversation: Conversation;
  context: MessageContext;
  onBack: () => void;
  onReply: (message: Message) => void;
  onOpenContext: (id: string) => void;
}) {
  const userId = useAuthStore((state) => state.user?._id);
  const offline = useAuthStore((state) => state.offlineSession);
  const updates = useChatStore((state) => state.messageUpdates);
  const [page, setPage] = useState<MessageWindow>(() => ({
    items: context.messages,
    nextCursor: context.olderCursor ?? null,
    hasMore: !!context.olderCursor,
    newerCursor: context.newerCursor ?? null,
  }));
  const [source, setSource] = useState({ context, version: 0 });
  // A newly authorized context response replaces pages that may predate a sync reset.
  if (source.context !== context) {
    setSource({ context, version: source.version + 1 });
    setPage({ items: context.messages, nextCursor: context.olderCursor ?? null,
      hasMore: !!context.olderCursor, newerCursor: context.newerCursor ?? null });
  }
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, [context]);
  const messages = useMemo(() => {
    const refreshed = Object.fromEntries(
      context.messages.map((message) => [message._id, message]),
    );
    return page.items.map((message) => ({
      ...applyMessageUpdates(applyMessageUpdates(message, refreshed), updates),
      isOwn: message.senderId === userId,
    }));
  }, [page.items, updates, context.messages, userId]);
  const newerCursor =
    page.newerCursor ??
    ((conversation.messageSequence ?? 0) > (page.items.at(-1)?.sequence ?? 0)
      ? page.items.at(-1)?._id
      : null);
  const load = useCallback(
    async (direction: HistoryDirection) => {
      if (pending.current || !userId || offline) return;
      const cursor =
        direction === "latest"
          ? undefined
          : direction === "older"
            ? page.nextCursor
            : newerCursor;
      if (direction !== "latest" && !cursor) return;
      const controller = new AbortController();
      pending.current = controller;
      setPage((current) => ({
        ...current,
        loading: direction,
        error: undefined,
      }));
      try {
        const result = await chatService.fetchMessages(
          conversation._id,
          cursor ?? undefined,
          direction === "newer" ? "newer" : "older",
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          useAuthStore.getState().user?._id !== userId
        )
          return;
        setPage((current) =>
          mergeHistoryPage(current, result.messages, result.cursor, direction),
        );
      } catch (error) {
        if (
          controller.signal.aborted ||
          useAuthStore.getState().user?._id !== userId
        )
          return;
        if (
          isAxiosError(error) &&
          [403, 404].includes(error.response?.status ?? 0)
        ) {
          useChatStore
            .getState()
            .removeGroupAccess({
              conversationId: conversation._id,
              revision: conversation.group?.revision ?? 0,
              groupId: conversation.channel?.groupId,
            });
          onBack();
        } else setPage((current) => ({ ...current, error: direction }));
      } finally {
        if (pending.current === controller) pending.current = null;
        if (!controller.signal.aborted)
          setPage((current) => ({ ...current, loading: undefined }));
      }
    },
    [
      conversation._id,
      conversation.group?.revision,
      conversation.channel?.groupId,
      offline,
      onBack,
      page.nextCursor,
      newerCursor,
      userId,
    ],
  );
  return (
    <section
      aria-label="Message context"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex items-center justify-between gap-2 border-b bg-background px-4 py-2">
        <h3 className="text-sm font-medium">Message context</h3>
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to chat
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <VirtualMessageList
          key={source.version}
          conversation={conversation}
          messages={messages}
          anchorId={context.anchorId}
          positionKey={`${userId}:${conversation._id}:context:${context.anchorId}`}
          hasOlder={page.hasMore}
          hasNewer={!!newerCursor}
          loading={page.loading}
          error={page.error}
          offline={offline}
          onLoad={load}
          onReply={onReply}
          onOpenContext={onOpenContext}
        />
      </div>
    </section>
  );
}
