import { isAxiosError } from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  scheduledMessageService,
  type ScheduledMessage,
  type ScheduledMessagePage,
  type ScheduleView,
} from "@/services/scheduledMessageService";
import { useSocketStore } from "@/stores/useSocketStore";

const scheduleTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const statusLabel = {
  pending: "Scheduled",
  sent: "Sent",
  cancelled: "Cancelled",
  failed: "Failed",
};
const failureLabel = {
  "conversation-unavailable": "Conversation access changed before delivery.",
  "reply-unavailable": "The original message was unavailable at delivery time.",
  "delivery-failed": "Delivery failed after retrying.",
};

export default function ScheduledMessagesList({
  conversationId,
  view,
}: {
  conversationId: string;
  view: ScheduleView;
}) {
  const socket = useSocketStore((state) => state.socket);
  const [page, setPage] = useState<ScheduledMessagePage>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
  const listRequest = useRef<AbortController>(null);
  const cancelRequest = useRef<AbortController>(null);
  useEffect(() => () => cancelRequest.current?.abort(), []);

  const load = useCallback(
    async (cursor?: string) => {
      listRequest.current?.abort();
      const controller = new AbortController();
      listRequest.current = controller;
      setLoadingMore(!!cursor);
      try {
        const next = await scheduledMessageService.list(
          conversationId,
          view,
          cursor,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setLoadError(false);
        setPage((previous) => {
          const items = new Map(
            (cursor ? (previous?.items ?? []) : []).map((item) => [
              item.id,
              item,
            ]),
          );
          for (const item of next.items) items.set(item.id, item);
          return { items: [...items.values()], nextCursor: next.nextCursor };
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (
          isAxiosError(error) &&
          [403, 404].includes(error.response?.status ?? 0)
        )
          setPage(undefined);
        setLoadError(true);
      } finally {
        if (!controller.signal.aborted) {
          listRequest.current = null;
          setLoadingMore(false);
        }
      }
    },
    [conversationId, view],
  );

  useEffect(() => {
    void load();
    const refresh = () => {
      if (!listRequest.current && !cancelRequest.current) void load();
    };
    const changed = (event: { conversationId: string }) => {
      if (event.conversationId === conversationId && !cancelRequest.current)
        void load();
    };
    const interval = window.setInterval(refresh, 15_000);
    socket?.on("scheduled-messages-changed", changed).on("chat-ready", refresh);
    return () => {
      window.clearInterval(interval);
      socket
        ?.off("scheduled-messages-changed", changed)
        .off("chat-ready", refresh);
      listRequest.current?.abort();
    };
  }, [conversationId, load, socket]);

  const cancel = async (id: string) => {
    if (cancelRequest.current) return;
    setCancelling(true);
    setError("");
    const controller = new AbortController();
    cancelRequest.current = controller;
    try {
      await scheduledMessageService.cancel(
        conversationId,
        id,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPage(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.filter((item) => item.id !== id),
          },
      );
      void load();
    } catch (error) {
      if (controller.signal.aborted) return;
      const changed =
        isAxiosError(error) && [404, 409].includes(error.response?.status ?? 0);
      if (changed) void load();
      setError(
        changed
          ? "This schedule changed before it could be cancelled. Check History."
          : "Couldn't cancel the schedule. Try again.",
      );
    } finally {
      if (!controller.signal.aborted) {
        setSelectedId(undefined);
        setCancelling(false);
        cancelRequest.current = null;
      }
    }
  };

  const renderedTime = (item: ScheduledMessage) =>
    scheduleTime.format(new Date(item.completedAt ?? item.sendAt));
  const activeSelection = page?.items.some(({ id }) => id === selectedId)
    ? selectedId
    : undefined;

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {loadError && (
        <p className="text-sm text-destructive" role="alert">
          Couldn't load scheduled messages.
        </p>
      )}
      {!page &&
        (loadError ? (
          <Button
            variant="outline"
            onClick={() => {
              setLoadError(false);
              void load();
            }}
          >
            Retry
          </Button>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Loading schedules…
          </p>
        ))}
      {page?.items.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {view === "pending"
            ? "No messages scheduled here."
            : "No schedule history here."}
        </p>
      )}
      {!!page?.items.length && (
        <ul className="max-h-[44dvh] divide-y overflow-y-auto rounded-md border">
          {page.items.map((item) => (
            <li key={item.id} className="space-y-2 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                  {statusLabel[item.status]}{" "}
                  <time dateTime={item.completedAt ?? item.sendAt}>
                    {renderedTime(item)}
                  </time>
                </p>
                {item.status === "pending" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={cancelling || !!activeSelection}
                    aria-label={"Cancel schedule for " + renderedTime(item)}
                    onClick={() => setSelectedId(item.id)}
                  >
                    Cancel
                  </Button>
                )}
              </div>
              {item.content && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  {item.content}
                </p>
              )}
              {item.failureReason && (
                <p className="text-xs text-muted-foreground">
                  {failureLabel[item.failureReason]}
                </p>
              )}
              {activeSelection === item.id && (
                <div className="space-y-2 rounded-md bg-muted p-2">
                  <p className="text-sm">Cancel this scheduled message?</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={cancelling}
                      onClick={() => setSelectedId(undefined)}
                    >
                      Keep
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={cancelling}
                      onClick={() => void cancel(item.id)}
                    >
                      {cancelling ? "Cancelling…" : "Cancel schedule"}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button
          type="button"
          variant="outline"
          disabled={loadingMore || cancelling}
          onClick={() => {
            setError("");
            void load(page.nextCursor ?? undefined);
          }}
        >
          {loadingMore ? "Loading…" : "Load more"}
        </Button>
      )}
    </div>
  );
}
