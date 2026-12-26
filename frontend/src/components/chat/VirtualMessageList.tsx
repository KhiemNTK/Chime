import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { timelinePositions } from "@/lib/timelinePosition";
import type {
  Conversation,
  HistoryDirection,
  Message,
  PendingMessage,
} from "@/types/chat";
import MessageItem from "./MessageItem";
import PendingMessageItem from "./PendingMessageItem";

type Row = { key: string } & (
  { message: Message; pending?: never } | { pending: PendingMessage; message?: never }
);
const firstIndex = 1_000_000_000;
const noPending: PendingMessage[] = [];
const noop = () => {};

export interface VirtualMessageListProps {
  conversation: Conversation;
  messages: Message[];
  positionKey: string;
  pending?: PendingMessage[];
  anchorId?: string;
  hasOlder?: boolean;
  hasNewer?: boolean;
  loading?: HistoryDirection;
  error?: HistoryDirection;
  offline?: boolean;
  onLoad: (direction: HistoryDirection) => Promise<void>;
  onReply: (message: Message) => void;
  onOpenContext: (id: string) => void;
  onRetry?: (id: string) => void;
  onDismiss?: (id: string) => void;
}

export default function VirtualMessageList({
  conversation,
  messages,
  positionKey,
  pending = noPending,
  anchorId,
  hasOlder,
  hasNewer,
  loading,
  error,
  offline,
  onLoad,
  onReply,
  onOpenContext,
  onRetry = noop,
  onDismiss = noop,
}: VirtualMessageListProps) {
  const list = useRef<VirtuosoHandle>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const frame = useRef<number>(0);
  const [atBottom, setAtBottom] = useState(true);
  const data = useMemo<Row[]>(
    () => [
      ...messages.map((message) => ({ key: message._id, message })),
      ...(!hasNewer
        ? pending.map((item) => ({
            key: "pending:" + item.clientMessageId,
            pending: item,
          }))
        : []),
    ],
    [messages, pending, hasNewer],
  );
  const [indices, setIndices] = useState({ data, first: firstIndex, epoch: 0 });
  // Adjust alongside props before children commit, keeping the same logical indices on prepend/trim.
  if (indices.data !== data) {
    const prepended = data.findIndex(({ key }) => key === indices.data[0]?.key);
    const removed = indices.data.findIndex(({ key }) => key === data[0]?.key);
    setIndices({
      data,
      first:
        prepended >= 0
          ? indices.first - prepended
          : removed >= 0
            ? indices.first + removed
            : firstIndex,
      epoch: prepended < 0 && removed < 0 ? indices.epoch + 1 : indices.epoch,
    });
  }
  const [initial] = useState(() => {
    const saved = timelinePositions.get(positionKey);
    const target =
      anchorId ?? (!saved?.atBottom ? saved?.messageId : undefined);
    const index = target ? messages.findIndex(({ _id }) => _id === target) : -1;
    return index >= 0
      ? {
          index,
          align: anchorId ? ("center" as const) : ("start" as const),
          offset: anchorId ? 0 : -(saved?.offset ?? 0),
        }
      : { index: "LAST" as const, align: "end" as const };
  });
  const remember = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-message-id]"),
    ].find((item) => item.getBoundingClientRect().bottom > top + 1);
    if (row?.dataset.messageId)
      timelinePositions.set(positionKey, {
        messageId: row.dataset.messageId,
        offset:
          (row.closest("[data-timeline-key]") ?? row).getBoundingClientRect()
            .top - top,
        atBottom:
          element.scrollHeight - element.clientHeight - element.scrollTop < 64,
      });
  }, [positionKey]);
  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      remember();
    });
  }, [remember]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      remember();
    },
    [remember],
  );

  const latest = async () => {
    if (hasNewer) await onLoad("latest");
    requestAnimationFrame(() =>
      list.current?.scrollToIndex({ index: "LAST", align: "end" }),
    );
  };

  return (
    <section
      className="relative flex h-full min-h-0 flex-col"
      aria-label="Conversation messages"
    >
      <div className="flex h-8 shrink-0 justify-center">
        {hasOlder && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!!loading || offline}
            onClick={() => void onLoad("older")}
          >
            {loading === "older"
              ? "Loading older messages…"
              : error === "older"
                ? "Retry older messages"
                : "Load older messages"}
          </Button>
        )}
      </div>
      <Virtuoso<Row>
        key={indices.epoch}
        ref={list}
        aria-label="Message timeline"
        data-testid="message-timeline"
        tabIndex={0}
        className="beautiful-scrollbar min-h-0 flex-1"
        style={{ overflowAnchor: "none" }}
        data={data}
        firstItemIndex={indices.first}
        initialTopMostItemIndex={
          indices.epoch ? { index: "LAST", align: "end" } : initial
        }
        defaultItemHeight={100}
        increaseViewportBy={{ top: 250, bottom: 250 }}
        alignToBottom
        followOutput={(bottom) => (bottom && !hasNewer ? "auto" : false)}
        atBottomThreshold={64}
        atBottomStateChange={setAtBottom}
        scrollerRef={(element) => {
          scroller.current = element instanceof HTMLElement ? element : null;
        }}
        onScroll={onScroll}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.altKey || event.shiftKey || event.metaKey) return;
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            list.current?.scrollToIndex({ index: event.key === 'Home' ? 0 : 'LAST', align: event.key === 'Home' ? 'start' : 'end' });
          }
        }}
        startReached={() => {
          if (hasOlder && !loading && !error && !offline) void onLoad("older");
        }}
        endReached={() => {
          if (hasNewer && !loading && !error && !offline) void onLoad("newer");
        }}
        computeItemKey={(_, row) => row.key}
        itemContent={(absolute, row) => {
          const index = absolute - indices.first;
          const message = row.message;
          return (
            <div className="px-4 py-1" data-timeline-key={row.key}>
              {message ? (
                <div
                  className={
                    message._id === anchorId
                      ? "rounded-lg bg-primary/10 p-2 ring-1 ring-primary/50"
                      : undefined
                  }
                  aria-label={
                    message._id === anchorId ? "Selected message" : undefined
                  }
                >
                  <MessageItem
                    message={message}
                    olderMessage={data[index - 1]?.message}
                    newerMessage={data[index + 1]?.message}
                    selectedConvo={conversation}
                    onReply={onReply}
                    onOpenContext={onOpenContext}
                  />
                </div>
              ) : (
                row.pending && (
                  <PendingMessageItem
                    message={row.pending}
                    onRetry={onRetry}
                    onDismiss={onDismiss}
                  />
                )
              )}
            </div>
          );
        }}
      />
      <div className="flex h-8 shrink-0 justify-center">
        {hasNewer && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!!loading || offline}
            onClick={() => void onLoad("newer")}
          >
            {loading === "newer"
              ? "Loading newer messages…"
              : error === "newer"
                ? "Retry newer messages"
                : "Load newer messages"}
          </Button>
        )}
      </div>
      {(!atBottom || hasNewer) && (
        <Button
          aria-label="Jump to latest messages"
          className="absolute right-4 bottom-12 shadow-md"
          size="sm"
          disabled={!!loading || (hasNewer && offline)}
          onClick={() => void latest()}
        >
          <ArrowDown aria-hidden="true" /> Latest messages
        </Button>
      )}
      {error === "latest" && (
        <p role="alert" className="text-center text-sm text-destructive">
          Could not load the latest messages. Try again.
        </p>
      )}
    </section>
  );
}
