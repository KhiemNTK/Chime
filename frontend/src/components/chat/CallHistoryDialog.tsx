import { History, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { useSocketStore } from "@/stores/useSocketStore";
import { useVoiceCallStore } from "@/stores/useVoiceCallStore";
import { voiceCallService, type CallHistoryEntry, type CallHistoryPage } from "@/services/voiceCallService";

const labels = {
  completed: "Connected call",
  missed: "Missed call",
  declined: "Declined call",
  cancelled: "Cancelled call",
  failed: "Connection failed",
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function describeCall(call: CallHistoryEntry) {
  const direction = call.direction === "incoming" ? "Incoming" : "Outgoing";
  if (!call.connectedAt) return direction;
  const seconds = Math.max(0, Math.floor((Date.parse(call.endedAt) - Date.parse(call.connectedAt)) / 1000));
  return `${direction} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function CallHistoryList({ conversationId, onCall }: { conversationId: string; onCall: () => void }) {
  const socket = useSocketStore((state) => state.socket);
  const busy = useVoiceCallStore((state) => !!state.call);
  const revision = useVoiceCallStore((state) =>
    state.lastHistoryEvent?.conversationId === conversationId ? state.lastHistoryEvent.id : undefined,
  );
  const [page, setPage] = useState<CallHistoryPage>();
  const [error, setError] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor?: string) => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      const result = await voiceCallService.history(conversationId, request.signal, cursor);
      if (request.signal.aborted) return;
      setPage((previous) => ({
        calls: cursor && previous ? [...previous.calls, ...result.calls] : result.calls,
        nextCursor: result.nextCursor,
      }));
      setError(false);
      if (result.calls.some(({ unread }) => unread)) {
        void voiceCallService.markSeen(conversationId, result.calls[0].id).catch(() => {});
      }
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) setLoadingMore(false);
    }
  }, [conversationId]);

  useEffect(() => {
    const refresh = () => { void load(); };
    refresh();
    socket?.on("chat-ready", refresh);
    return () => {
      socket?.off("chat-ready", refresh);
      pending.current?.abort();
    };
  }, [load, revision, socket]);

  if (!page && !error) return <p role="status" className="text-sm text-muted-foreground">Loading call history…</p>;

  return (
    <>
      {page?.calls.length === 0 && <p className="text-sm text-muted-foreground">No voice calls yet.</p>}
      {!!page?.calls.length && (
        <ul className="max-h-[50vh] divide-y overflow-y-auto" aria-label="Voice calls">
          {page.calls.map((call) => {
            const Icon = call.outcome === "missed" ? PhoneMissed : call.direction === "incoming" ? PhoneIncoming : PhoneOutgoing;
            return (
              <li key={call.id} className="flex items-center gap-3 py-3">
                <Icon aria-hidden="true" className={call.outcome === "missed" ? "size-4 text-destructive" : "size-4 text-muted-foreground"} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {call.outcome === "missed" && call.direction === "outgoing" ? "No answer" : labels[call.outcome]}
                    {call.unread && <span className="ml-2 text-xs text-destructive">New</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {describeCall(call)} · <time dateTime={call.startedAt}>{dateFormat.format(new Date(call.startedAt))}</time>
                  </p>
                </div>
                <Button variant="ghost" size="icon" disabled={busy} onClick={onCall} aria-label="Call again" title="Call again">
                  <Phone aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">Could not load call history.</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {!error && page?.nextCursor && (
        <Button variant="outline" disabled={loadingMore} onClick={() => {
          setLoadingMore(true);
          void load(page.nextCursor ?? undefined);
        }}>
          {loadingMore ? "Loading…" : "Load older calls"}
        </Button>
      )}
    </>
  );
}

export default function CallHistoryDialog({ conversationId, peerName }: { conversationId: string; peerName: string }) {
  const [manualOpen, setManualOpen] = useState(false);
  const [params, setParams] = useSearchParams();
  const start = useVoiceCallStore((state) => state.start);
  const linked = params.get("calls") === conversationId;
  const setOpen = (open: boolean) => {
    setManualOpen(open);
    if (!open && linked) setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete("calls");
      return next;
    }, { replace: true });
  };

  return (
    <Dialog open={manualOpen || linked} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Call history" title="Call history">
          <History aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Call history</DialogTitle>
          <DialogDescription className="break-words">Voice calls with {peerName}</DialogDescription>
        </DialogHeader>
        <CallHistoryList conversationId={conversationId} onCall={() => {
          setOpen(false);
          void start(conversationId, peerName);
        }} />
      </DialogContent>
    </Dialog>
  );
}
