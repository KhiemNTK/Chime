import { useEffect, useRef, useState } from "react";
import { Download, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { chatService } from "@/services/chatService";
import type { MessageAttachment as Attachment } from "@/types/chat";

export default function MessageAttachment({
  attachment,
  conversationId,
  messageId,
}: {
  attachment: Attachment;
  conversationId: string;
  messageId: string;
}) {
  const [preview, setPreview] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const open = async (disposition: "preview" | "download") => {
    if (pending) return;
    const controller = new AbortController();
    request.current = controller;
    if (disposition === "preview") {
      setPreview(undefined);
      setShowPreview(true);
      setLoaded(false);
    }
    setPending(true);
    setError("");
    try {
      const url = await chatService.getAttachmentUrl(
        conversationId,
        messageId,
        disposition,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (disposition === "preview") {
        setPreview(url);
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.rel = "noreferrer";
        link.click();
      }
    } catch {
      if (controller.signal.aborted) return;
      setError("Couldn't open the attachment. Try again.");
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return (
    <div className="min-w-0 space-y-2 rounded-md bg-background/40 p-2">
      <div className="flex items-start gap-2">
        <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="break-all text-sm font-medium">{attachment.name}</p>
          <p className="text-xs opacity-80">
            {attachment.size >= 1024 * 1024
              ? `${(attachment.size / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.max(1, Math.ceil(attachment.size / 1024))} KB`}
          </p>
        </div>
      </div>
      {showPreview && (
        <div
          className="relative aspect-[4/3] w-64 max-w-full overflow-hidden rounded bg-muted"
          aria-busy={!loaded && !error}
        >
          {!loaded && !error && (
            <span
              role="status"
              className="absolute inset-0 flex items-center justify-center text-xs"
            >
              Loading image…
            </span>
          )}
          {error && (
            <p
              role="alert"
              className="absolute inset-0 flex items-center justify-center p-3 text-xs"
            >
              {error}
            </p>
          )}
          {preview && (
            <img
              alt={attachment.name}
              src={preview}
              width={256}
              height={192}
              decoding="async"
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full object-contain"
              onLoad={() => setLoaded(true)}
              onError={() => {
                setPreview(undefined);
                setError("Couldn't load the image preview.");
              }}
            />
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {attachment.contentType.startsWith("image/") && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() => void open("preview")}
          >
            {preview ? "Reload image" : "View image"}
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={pending}
          onClick={() => void open("download")}
        >
          <Download /> Download
        </Button>
      </div>
      {pending && !showPreview && (
        <p role="status" className="text-xs">
          Opening attachment…
        </p>
      )}
      {error && !showPreview && (
        <p role="alert" className="text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
