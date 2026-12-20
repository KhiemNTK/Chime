import { useEffect, useId, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { useNavigate } from "react-router";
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
import { chatService } from "@/services/chatService";
import { useAuthStore } from "@/stores/useAuthStore";
import type { Conversation } from "@/types/chat";

export default function SharePostDialog({
  postId,
  onClose,
}: {
  postId: string;
  onClose: () => void;
}) {
  const [conversations, setConversations] = useState<Conversation[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const attempts = useRef(new Map<string, string>());
  const userId = useAuthStore((state) => state.user?._id);
  const navigate = useNavigate();
  const conversationControl = useId();

  useEffect(() => {
    let active = true;
    void chatService
      .fetchConversations()
      .then((page) => {
        if (active) {
          setConversations(page.conversations);
          setCursor(page.nextCursor);
        }
      })
      .catch(() => {
        if (active) setError("Couldn't load conversations.");
      });
    return () => {
      active = false;
    };
  }, []);

  const loadMore = async () => {
    if (!cursor || loadingMore || pending) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await chatService.fetchConversations(cursor);
      setConversations((previous) => [
        ...new Map(
          [...(previous ?? []), ...page.conversations].map((item) => [
            item._id,
            item,
          ]),
        ).values(),
      ]);
      setCursor(page.nextCursor);
    } catch {
      setError("Couldn't load more conversations.");
    } finally {
      setLoadingMore(false);
    }
  };

  const share = async () => {
    const conversation = conversations?.find(({ _id }) => _id === selected);
    if (!conversation || pending) return;
    setPending(true);
    setError("");
    try {
      const clientMessageId =
        attempts.current.get(selected) ?? crypto.randomUUID();
      attempts.current.set(selected, clientMessageId);
      await chatService.sendMessage({
        conversationId: selected,
        type: conversation.type,
        clientMessageId,
        content: "",
        sharedPostId: postId,
      });
      toast.success("Post shared.", {
        action: {
          label: "Open chat",
          onClick: () => navigate(`/?conversation=${selected}`),
        },
      });
      onClose();
    } catch (failure) {
      const detail = isAxiosError<{ message: string }>(failure)
        ? failure.response?.data?.message
        : undefined;
      setError(
        typeof detail === "string"
          ? detail
          : "Couldn't share this post. Try again.",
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
          <DialogTitle>Share to chat</DialogTitle>
          <DialogDescription>
            Only recipients who can view this post can open it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void share();
          }}
        >
          {!conversations && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading conversations…
            </p>
          )}
          {conversations?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No conversations available.
            </p>
          )}
          {!!conversations?.length && (
            <div className="space-y-1 text-sm">
              <label htmlFor={conversationControl}>Conversation</label>
              <select
                id={conversationControl}
                className="block w-full rounded-md border bg-background px-3 py-2"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
                required
                disabled={pending}
              >
                <option value="">Select a conversation</option>
                {conversations.map((conversation) => (
                  <option key={conversation._id} value={conversation._id}>
                    {conversation.type === "group"
                      ? conversation.group.name
                      : (conversation.participants.find(
                          ({ _id }) => _id !== userId,
                        )?.displayName ?? "Direct chat")}
                  </option>
                ))}
              </select>
            </div>
          )}
          {cursor && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingMore || pending}
              onClick={() => void loadMore()}
            >
              Load more conversations
            </Button>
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
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!selected || pending}>
              {pending ? "Sharing…" : "Share post"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
