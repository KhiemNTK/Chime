import { Button } from "@/components/ui/button";
import type { PendingMessage } from "@/types/chat";

export default function PendingMessageItem({
  message,
  onRetry,
  onDismiss,
}: {
  message: PendingMessage;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      className="flex flex-col items-end gap-1"
      data-pending-id={message.clientMessageId}
    >
      <div className="chat-bubble-sent max-w-xs rounded-lg px-3 py-2 text-sm opacity-80 lg:max-w-md">
        {message.content && (
          <p className="wrap-break-word">{message.content}</p>
        )}
        {message.file && <p className="break-all">{message.file.name}</p>}
      </div>
      {message.status === "failed" ? (
        <>
          <span className="text-xs text-destructive">
            {message.error ?? "Failed to send"}
          </span>
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onDismiss(message.clientMessageId)}
            >
              Dismiss
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={() => onRetry(message.clientMessageId)}
            >
              Retry
            </Button>
          </div>
        </>
      ) : (
        <span role="status" className="text-xs text-muted-foreground">
          {message.status === "sending"
            ? message.file && !message.attachmentId
              ? `Uploading… ${message.uploadProgress ?? 0}%`
              : "Sending…"
            : message.status === "saving"
              ? "Saving on this device…"
              : "Queued for delivery"}
        </span>
      )}
    </div>
  );
}
