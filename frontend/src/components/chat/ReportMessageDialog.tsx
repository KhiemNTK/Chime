import { useState } from "react";
import { isAxiosError } from "axios";
import { toast } from "sonner";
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
import { reportReasons, type ReportReason } from "@/types/moderation";
import type { Message } from "@/types/chat";

export default function ReportMessageDialog({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<ReportReason | "">("");
  const [details, setDetails] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!reason || pending) return;
    setPending(true);
    setError("");
    try {
      const result = await moderationService.report(
        message.conversationId,
        message._id,
        reason,
        details.trim(),
      );
      toast.success(
        result.created
          ? "Report sent to moderators."
          : "You already reported this message.",
      );
      onClose();
    } catch (failure) {
      const detail = isAxiosError<{ message: string }>(failure)
        ? failure.response?.data?.message
        : undefined;
      setError(
        typeof detail === "string"
          ? detail
          : "Couldn't send the report. Try again.",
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
          <DialogTitle>Report message</DialogTitle>
          <DialogDescription>
            Moderators can review the reported message and the details you
            provide.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>Reason</span>
            <select
              className="block w-full rounded-md border bg-background px-3 py-2"
              value={reason}
              onChange={(event) =>
                setReason(event.target.value as ReportReason | "")
              }
              required
            >
              <option value="">Select a reason</option>
              {Object.entries(reportReasons).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Additional details (optional)</span>
            <textarea
              className="block w-full rounded-md border bg-background px-3 py-2"
              rows={3}
              maxLength={500}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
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
            <Button type="submit" disabled={!reason || pending}>
              {pending ? "Sending…" : "Submit report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
