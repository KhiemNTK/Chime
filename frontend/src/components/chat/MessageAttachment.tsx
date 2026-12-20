import { useState } from "react";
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

  const open = async (disposition: "preview" | "download") => {
    setPending(true);
    setError("");
    try {
      const url = await chatService.getAttachmentUrl(
        conversationId,
        messageId,
        disposition,
      );
      if (disposition === "preview") {
        setPreview(url);
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.rel = "noreferrer";
        link.click();
      }
    } catch {
      setError("Couldn't open the attachment. Try again.");
    } finally {
      setPending(false);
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
      {preview && (
        <img
          alt={attachment.name}
          src={preview}
          referrerPolicy="no-referrer"
          className="max-h-64 max-w-full rounded object-contain"
          onError={() => {
            setPreview(undefined);
            setError("Couldn't load the image preview.");
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {attachment.contentType.startsWith("image/") && !preview && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() => void open("preview")}
          >
            View image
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
      {pending && (
        <p role="status" className="text-xs">
          Opening attachment…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
