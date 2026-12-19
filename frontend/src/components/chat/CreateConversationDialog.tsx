import { MessageSquarePlus, UsersRound } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isAxiosError } from "axios";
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
import { chatService } from "@/services/chatService";
import { friendService } from "@/services/friendService";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import { useSocketStore } from "@/stores/useSocketStore";
import type { Conversation } from "@/types/chat";
import type { Friend } from "@/types/user";
import UserAvatar from "./UserAvatar";

const maxInvitees = 99;

const errorMessage = (error: unknown, fallback: string) =>
  (isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message) ||
  fallback;

function ConversationForm({
  type,
  onCreated,
}: {
  type: Conversation["type"];
  onCreated: () => void;
}) {
  const isGroup = type === "group";
  const socket = useSocketStore((state) => state.socket);
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState<{
    revision: number;
    friends?: Friend[];
    error?: string;
  }>({ revision: -1 });
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!socket) return;
    socket.on("friends-changed", refresh);
    socket.on("connect", refresh);
    return () => {
      socket.off("friends-changed", refresh);
      socket.off("connect", refresh);
    };
  }, [socket, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    void friendService
      .listFriends(controller.signal)
      .then((friends) => {
        if (!controller.signal.aborted) setDirectory({ revision, friends });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setDirectory({
            revision,
            error: errorMessage(error, "Couldn't load friends."),
          });
      });
    return () => controller.abort();
  }, [revision]);

  const loading = directory.revision !== revision;
  const friends = directory.friends ?? [];
  const memberIds = selected.filter((id) =>
    friends.some((friend) => friend._id === id),
  );
  const query = filter.trim().toLowerCase();
  const matches = friends.filter(
    (friend) =>
      friend.displayName?.toLowerCase().includes(query) ||
      friend.username.toLowerCase().includes(query),
  );
  const canSubmit =
    !loading &&
    !submitting &&
    (isGroup ? !!name.trim() && memberIds.length >= 2 : memberIds.length === 1);

  const toggleFriend = (id: string) => {
    setSelected((current) => {
      if (!isGroup) return [id];
      if (current.includes(id))
        return current.filter((member) => member !== id);
      return current.length < maxInvitees ? [...current, id] : current;
    });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const userId = useAuthStore.getState().user?._id;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      const conversation = await chatService.createConversation(
        type,
        memberIds,
        isGroup ? name.trim() : undefined,
      );
      if (useAuthStore.getState().user?._id !== userId) return;
      useChatStore.getState().openConversation(conversation);
      onCreated();
    } catch (error) {
      setSubmitError(errorMessage(error, "Couldn't create the conversation."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)}>
      {isGroup && (
        <div className="space-y-2">
          <Label htmlFor="new-group-name">Group name</Label>
          <Input
            id="new-group-name"
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            disabled={submitting}
            required
          />
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="conversation-friend-filter">Filter friends</Label>
        <Input
          id="conversation-friend-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          disabled={submitting}
          placeholder="Name or username"
        />
      </div>

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading friends…
        </p>
      ) : directory.error ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">
            {directory.error}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </div>
      ) : friends.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add friends before starting a conversation.
        </p>
      ) : matches.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No friends match your search.
        </p>
      ) : (
        <fieldset
          className="max-h-60 space-y-1 overflow-y-auto"
          disabled={submitting}
        >
          <legend className="sr-only">
            {isGroup ? "Group members" : "Chat recipient"}
          </legend>
          {matches.map((friend) => {
            const checked = memberIds.includes(friend._id);
            return (
              <label
                key={friend._id}
                className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-accent"
              >
                <input
                  type={isGroup ? "checkbox" : "radio"}
                  name="conversation-friends"
                  checked={checked}
                  disabled={
                    isGroup && !checked && memberIds.length >= maxInvitees
                  }
                  onChange={() => toggleFriend(friend._id)}
                  className="size-4 shrink-0 accent-primary"
                />
                <UserAvatar
                  type="chat"
                  name={friend.displayName}
                  avatarUrl={friend.avatarUrl ?? undefined}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {friend.displayName}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    @{friend.username}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {submitError && (
        <p role="alert" className="text-sm text-destructive">
          {submitError}
        </p>
      )}
      <div className="flex items-center justify-end gap-3">
        {isGroup && (
          <span className="text-sm text-muted-foreground">
            {memberIds.length} selected
          </span>
        )}
        <Button type="submit" disabled={!canSubmit}>
          {submitting ? "Opening…" : isGroup ? "Create group" : "Start chat"}
        </Button>
      </div>
    </form>
  );
}

export default function CreateConversationDialog({
  type,
}: {
  type: Conversation["type"];
}) {
  const isGroup = type === "group";
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={isGroup ? "ghost" : "outline"}
          size="sm"
          className={isGroup ? undefined : "w-full"}
        >
          {isGroup ? <UsersRound /> : <MessageSquarePlus />}
          {isGroup ? "New group" : "New chat"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isGroup ? "New group" : "New chat"}</DialogTitle>
          <DialogDescription>
            {isGroup
              ? "Choose at least two friends for the group."
              : "Choose a friend to start a direct conversation."}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <ConversationForm type={type} onCreated={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}
