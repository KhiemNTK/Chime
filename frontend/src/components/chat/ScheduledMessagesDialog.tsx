import { isAxiosError } from "axios";
import { CalendarClock } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  scheduledMessageService,
  type ScheduleView,
} from "@/services/scheduledMessageService";
import { useAuthStore } from "@/stores/useAuthStore";
import ScheduledMessagesList from "./ScheduledMessagesList";

type View = "schedule" | ScheduleView;
type SchedulePayload = { content: string; replyToId?: string; sendAt: string };
const views: { id: View; label: string }[] = [
  { id: "schedule", label: "Schedule" },
  { id: "pending", label: "Upcoming" },
  { id: "history", label: "History" },
];
const maxDelay = 30 * 24 * 60 * 60 * 1000;
const toLocalInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
const localTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "long",
});

export default function ScheduledMessagesDialog({
  conversationId,
  draft,
  replyToId,
  disabledReason,
  onScheduled,
}: {
  conversationId: string;
  draft: string;
  replyToId?: string;
  disabledReason?: string;
  onScheduled: () => void;
}) {
  const accessToken = useAuthStore((state) => state.accessToken);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("pending");
  const [content, setContent] = useState("");
  const [sendAt, setSendAt] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const request = useRef<AbortController>(null);
  const idempotency = useRef<{
    key: string;
    id: string;
    payload: SchedulePayload;
  }>(null);
  const selectedDate = new Date(sendAt);
  const validDate =
    Number.isFinite(selectedDate.getTime()) &&
    toLocalInput(selectedDate) === sendAt;
  const now = Date.now();

  useEffect(() => () => request.current?.abort(), []);

  const changeOpen = (next: boolean) => {
    if (request.current) return;
    if (next) {
      const pending = idempotency.current?.payload;
      setContent(pending?.content ?? draft);
      setError("");
      setSendAt(
        toLocalInput(
          pending
            ? new Date(pending.sendAt)
            : new Date(Date.now() + 5 * 60_000),
        ),
      );
      setView(
        (pending || draft.trim()) && !disabledReason ? "schedule" : "pending",
      );
    }
    setOpen(next);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (request.current || disabledReason || !content.trim()) return;
    if (!validDate) {
      setError("Choose a valid local time in the next 30 days.");
      return;
    }
    const payload = {
      content: content.trim(),
      replyToId,
      sendAt: selectedDate.toISOString(),
    };
    const key = JSON.stringify(payload);
    if (idempotency.current?.key !== key) {
      const delay = selectedDate.getTime() - Date.now();
      if (delay <= 0 || delay > maxDelay) {
        setError("Choose a valid local time in the next 30 days.");
        return;
      }
      idempotency.current = { key, payload, id: crypto.randomUUID() };
    }
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setSubmitting(true);
    try {
      const item = await scheduledMessageService.create(
        conversationId,
        {
          ...payload,
          clientRequestId: idempotency.current.id,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      idempotency.current = null;
      if (item.status === "pending" || item.status === "sent") {
        setContent("");
        onScheduled();
      }
      setView(item.status === "pending" ? "pending" : "history");
      toast.success(
        item.status === "pending"
          ? "Message scheduled."
          : "Schedule already processed.",
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(
          (isAxiosError<{ message?: string }>(error) &&
            error.response?.data?.message) ||
            "Couldn't confirm the schedule. Retry with the same text and time.",
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setSubmitting(false);
      }
    }
  };

  return (
    <Dialog open={open && !!accessToken} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Scheduled messages"
          title="Scheduled messages"
          disabled={!accessToken}
        >
          <CalendarClock />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto"
        onEscapeKeyDown={(event) => {
          if (submitting) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (submitting) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Scheduled messages</DialogTitle>
          <DialogDescription>
            Choose when a text message is sent in this conversation.
          </DialogDescription>
        </DialogHeader>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label="Schedule views"
        >
          {views.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={view === id ? "secondary" : "ghost"}
              disabled={submitting}
              aria-pressed={view === id}
              onClick={() => setView(id)}
            >
              {label}
            </Button>
          ))}
        </div>
        {view === "schedule" ? (
          <form
            className="space-y-3"
            noValidate
            onSubmit={(event) => void submit(event)}
          >
            {disabledReason && (
              <p className="text-sm text-muted-foreground">{disabledReason}</p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="scheduled-message-content">Message text</Label>
              <Textarea
                id="scheduled-message-content"
                value={content}
                maxLength={2000}
                disabled={submitting}
                required
                onChange={(event) => setContent(event.target.value)}
              />
            </div>
            {replyToId && (
              <p className="text-xs text-muted-foreground">
                This message will be sent as a reply.
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="scheduled-message-time">
                Send at (local time)
              </Label>
              <Input
                id="scheduled-message-time"
                type="datetime-local"
                value={sendAt}
                min={toLocalInput(new Date(now))}
                max={toLocalInput(new Date(now + maxDelay))}
                disabled={submitting}
                required
                onChange={(event) => setSendAt(event.target.value)}
              />
              {validDate && (
                <p className="text-xs text-muted-foreground">
                  {localTime.format(selectedDate)}
                </p>
              )}
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <Button
              type="submit"
              disabled={
                submitting || !!disabledReason || !content.trim() || !sendAt
              }
            >
              {submitting ? "Scheduling…" : "Schedule send"}
            </Button>
          </form>
        ) : (
          open &&
          accessToken && (
            <ScheduledMessagesList
              key={view}
              conversationId={conversationId}
              view={view}
            />
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
