import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { notificationService } from "@/services/notificationService";

export default function ConversationNotifications({
  conversationId,
}: {
  conversationId: string;
}) {
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    notificationService
      .getMuted(conversationId)
      .then((value) => {
        if (active) setMuted(value);
      })
      .catch(() => {
        if (active) setError("Couldn't load notification settings.");
      });
    return () => {
      active = false;
    };
  }, [conversationId, open]);

  const toggle = async () => {
    if (muted === undefined || pending) return;
    setPending(true);
    setError("");
    try {
      setMuted(await notificationService.setMuted(conversationId, !muted));
    } catch {
      setError("Couldn't save the notification setting. Try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setMuted(undefined);
          setError("");
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Conversation notifications"
        >
          {muted ? <BellOff /> : <Bell />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="space-y-2">
        <p className="text-sm">
          Mute browser notifications for this conversation, including mentions.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {muted === undefined && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        )}
        {muted !== undefined && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void toggle()}
          >
            {pending
              ? "Saving…"
              : muted
                ? "Unmute conversation"
                : "Mute conversation"}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
