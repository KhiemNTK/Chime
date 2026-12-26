import { useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { Link, Navigate } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { moderationService } from "@/services/moderationService";
import { useAuthStore } from "@/stores/useAuthStore";
import {
  reportReasons,
  type MessageReport,
  type ReportAction,
  type ReportStatus,
} from "@/types/moderation";

const statusLabels = {
  open: "Open",
  resolved: "Removed",
  dismissed: "Dismissed",
} as const;
const formatDate = (value: string) => new Date(value).toLocaleString();
const person = (user: MessageReport["senderId"]) =>
  user.displayName || user.username || String(user._id);

function ReviewDialog({
  report,
  action,
  onClose,
  onComplete,
}: {
  report: MessageReport;
  action: ReportAction;
  onClose: () => void;
  onComplete: () => void;
}) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const removing = action === "remove";

  const review = async () => {
    if (!note.trim() || pending) return;
    setPending(true);
    setError("");
    try {
      await moderationService.decide(report._id, action, note.trim());
      onComplete();
    } catch (failure) {
      const message = isAxiosError<{ message: string }>(failure)
        ? failure.response?.data?.message
        : undefined;
      setError(
        typeof message === "string"
          ? message
          : "Couldn't save this decision. Try again.",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {removing ? "Remove reported message?" : "Dismiss report?"}
          </DialogTitle>
          <DialogDescription>
            {removing
              ? "The message will be removed for everyone in the conversation."
              : "This closes the report and keeps the original message visible."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void review();
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>Decision note</span>
            <textarea
              className="block w-full rounded-md border bg-background px-3 py-2"
              rows={3}
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              required
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant={removing ? "destructive" : "default"}
              disabled={!note.trim() || pending}
            >
              {pending
                ? "Saving…"
                : removing
                  ? "Remove message"
                  : "Dismiss report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Queue({
  status,
  refresh,
}: {
  status: ReportStatus;
  refresh: () => void;
}) {
  const [reports, setReports] = useState<MessageReport[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<{
    report: MessageReport;
    action: ReportAction;
  }>();
  const nextRequest = useRef<AbortController>(null);

  useEffect(() => {
    const request = new AbortController();
    void moderationService
      .list(status, request.signal)
      .then((page) => {
        if (request.signal.aborted) return;
        setReports(page.reports);
        setCursor(page.nextCursor);
      })
      .catch(() => {
        if (!request.signal.aborted)
          setError("Couldn't load the moderation queue.");
      });
    return () => {
      request.abort();
      nextRequest.current?.abort();
    };
  }, [status]);

  const loadMore = async () => {
    if (!cursor || nextRequest.current) return;
    const request = new AbortController();
    nextRequest.current = request;
    setLoadingMore(true);
    setError("");
    try {
      const page = await moderationService.list(status, request.signal, cursor);
      if (!request.signal.aborted) {
        setReports((previous) => [...(previous ?? []), ...page.reports]);
        setCursor(page.nextCursor);
      }
    } catch {
      if (!request.signal.aborted) setError("Couldn't load more reports.");
    } finally {
      if (!request.signal.aborted) {
        nextRequest.current = null;
        setLoadingMore(false);
      }
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            Reload
          </Button>
        </div>
      )}
      {!reports && !error && (
        <p role="status" className="text-muted-foreground">
          Loading reports…
        </p>
      )}
      {reports?.length === 0 && (
        <p className="rounded-lg border p-5 text-muted-foreground">
          No {statusLabels[status].toLowerCase()} reports.
        </p>
      )}
      {reports?.map((report) => (
        <article
          key={report._id}
          className="space-y-3 rounded-lg border bg-card p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{reportReasons[report.reason]}</h2>
            <time
              dateTime={report.createdAt}
              className="text-xs text-muted-foreground"
            >
              {formatDate(report.createdAt)}
            </time>
          </div>
          <p className="text-sm text-muted-foreground">
            Reported by {person(report.reporterId)} · Sent by{" "}
            {person(report.senderId)}
          </p>
          <blockquote className="whitespace-pre-wrap wrap-break-word rounded-md bg-muted p-3 text-sm">
            {report.evidence.content || "No message text"}
            {report.evidence.hadAttachment && (
              <span className="mt-1 block text-xs text-muted-foreground">
                The reported message included an attachment.
              </span>
            )}
          </blockquote>
          {report.details && (
            <p className="whitespace-pre-wrap wrap-break-word text-sm">
              {report.details}
            </p>
          )}
          {report.decision ? (
            <div className="space-y-1 border-t pt-3 text-sm">
              <p className="font-medium">
                {statusLabels[report.status]} by{" "}
                {person(report.decision.actorId)}
              </p>
              <time
                dateTime={report.decision.decidedAt}
                className="text-xs text-muted-foreground"
              >
                {formatDate(report.decision.decidedAt)}
              </time>
              <p className="whitespace-pre-wrap wrap-break-word">
                {report.decision.note}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSelected({ report, action: "dismiss" })}
              >
                Dismiss report
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setSelected({ report, action: "remove" })}
              >
                Remove message
              </Button>
            </div>
          )}
        </article>
      ))}
      {cursor && (
        <Button
          variant="outline"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? "Loading…" : "Load more reports"}
        </Button>
      )}
      {selected && (
        <ReviewDialog
          {...selected}
          onClose={() => setSelected(undefined)}
          onComplete={refresh}
        />
      )}
    </div>
  );
}

export default function ModerationPage() {
  const canReview = useAuthStore((state) => state.user?.permissions?.reviewReports);
  const [status, setStatus] = useState<ReportStatus>("open");
  const [refreshKey, setRefreshKey] = useState(0);
  if (!canReview) return <Navigate to="/" replace />;

  return (
    <main className="mx-auto min-h-svh max-w-3xl space-y-5 px-4 py-6">
      <Button variant="ghost" size="sm" asChild>
        <Link to="/">
          <ArrowLeft /> Back to chats
        </Link>
      </Button>
      <h1 className="text-2xl font-semibold">Message moderation</h1>
      <nav aria-label="Report status" className="flex flex-wrap gap-2">
        {(Object.keys(statusLabels) as ReportStatus[]).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={value === status ? "default" : "outline"}
            aria-pressed={value === status}
            onClick={() => setStatus(value)}
          >
            {statusLabels[value]}
          </Button>
        ))}
      </nav>
      <Queue
        key={`${status}-${refreshKey}`}
        status={status}
        refresh={() => setRefreshKey((key) => key + 1)}
      />
    </main>
  );
}
