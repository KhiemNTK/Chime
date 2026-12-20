import { useState } from "react";
import { isAxiosError } from "axios";
import { Ellipsis, Flag, Pencil, Reply, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { chatService } from "@/services/chatService";
import { useChatStore } from "@/stores/useChatStore";
import type { Message } from "@/types/chat";
import ReportMessageDialog from "./ReportMessageDialog";

export default function MessageActions({
  message,
  onReply,
}: {
  message: Message;
  onReply: (message: Message) => void;
}) {
  const [action, setAction] = useState<{
    type: "edit" | "delete";
    original: Message;
  }>();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const applyUpdate = useChatStore((state) => state.applyMessageUpdate);

  const begin = (type: "edit" | "delete") => {
    setDraft(message.content ?? "");
    setError("");
    setAction({ type, original: message });
  };

  const save = async () => {
    if (!action || pending) return;
    setPending(true);
    setError("");
    try {
      applyUpdate(
        await chatService.updateMessage(
          action.original,
          action.type === "edit" ? draft.trim() : undefined,
        ),
      );
      setAction(undefined);
    } catch (failure) {
      const detail = isAxiosError<{ message?: string }>(failure)
        ? failure.response?.data?.message
        : undefined;
      setError(detail ?? "Couldn't change the message. Try again.");
    } finally {
      setPending(false);
    }
  };

  const editing = action?.type === "edit";

  return (
    <>
      {!message.deletedAt && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label="Message actions"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={message.isOwn ? "end" : "start"}>
            <DropdownMenuItem onSelect={() => onReply(message)}>
              <Reply /> Reply
            </DropdownMenuItem>
            {message.isOwn && (
              <>
                <DropdownMenuItem onSelect={() => begin("edit")}>
                  <Pencil /> Edit message
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => begin("delete")}
                >
                  <Trash2 /> Delete message
                </DropdownMenuItem>
              </>
            )}
            {!message.isOwn && <DropdownMenuItem onSelect={() => setReportOpen(true)}><Flag /> Report message</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {reportOpen && <ReportMessageDialog message={message} onClose={() => setReportOpen(false)} />}
      {action && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setAction(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {editing ? "Edit message" : "Delete message?"}
              </DialogTitle>
              <DialogDescription>
                {editing
                  ? "Update the message text."
                  : "Everyone in this conversation will see that the message was deleted."}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              {editing && (
                <textarea
                  aria-label="Message text"
                  className="min-h-24 w-full rounded-md border bg-background p-3 text-sm"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={2000}
                  required
                />
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => setAction(undefined)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={editing ? "default" : "destructive"}
                  disabled={pending || (editing && !draft.trim())}
                >
                  {pending
                    ? "Saving…"
                    : editing
                      ? "Save changes"
                      : "Delete message"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
