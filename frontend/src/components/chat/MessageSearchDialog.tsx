import { isAxiosError } from "axios";
import { Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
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
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import { useSocketStore } from "@/stores/useSocketStore";
import type {
  Conversation,
  GroupChange,
  GroupMessageSearchFilters,
  GroupMessageSearchHit,
  MessageContext,
} from "@/types/chat";

type Result = Omit<GroupMessageSearchHit, "channelName" | "isGeneral"> & {
  channel?: string;
};
type SearchSelection = (result: MessageContext, target?: Conversation) => void;
type ResultPage = {
  items: Result[];
  nextCursor: string | null;
  filters: GroupMessageSearchFilters;
};

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const errorMessage = (error: unknown, fallback: string) =>
  (isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message) ||
  fallback;

const dayBoundary = (value: string, nextDay = false) => {
  if (!value) return undefined;
  const date = new Date(value + "T00:00:00");
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
};

function MessageSearch({
  conversation,
  groupId,
  onSelect,
}: {
  conversation: Conversation;
  groupId?: string;
  onSelect: SearchSelection;
}) {
  const [input, setInput] = useState("");
  const [senderId, setSenderId] = useState("");
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [attachments, setAttachments] = useState(false);
  const [results, setResults] = useState<ResultPage>();
  const [pending, setPending] = useState<"search" | "more" | "context">();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const socket = useSocketStore((state) => state.socket);
  const cachedGroup = useChatStore((state) =>
    state.conversations.find(({ _id }) => _id === groupId),
  );
  const [loadedGroup, setLoadedGroup] = useState<Conversation>();
  const members = cachedGroup?.participants ?? loadedGroup?.participants ?? [];
  const request = useRef<AbortController>(null);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!groupId || cachedGroup) return;
    const controller = new AbortController();
    void chatService
      .fetchConversation(groupId, controller.signal)
      .then((group) => {
        if (!controller.signal.aborted) setLoadedGroup(group);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cachedGroup, groupId]);

  useEffect(() => {
    if (!groupId || !socket) return;
    const invalidate = () => {
      request.current?.abort();
      request.current = null;
      setResults(undefined);
      setPending(undefined);
      setError(undefined);
      setNotice("Search again to check current channel access.");
    };
    const directoryChanged = (event: { groupId: string }) => {
      if (event.groupId === groupId) invalidate();
    };
    const accessRevoked = (event: GroupChange) => {
      if (event.groupId === groupId || event.conversationId === groupId)
        invalidate();
    };
    socket
      .on("channels-changed", directoryChanged)
      .on("group-access-revoked", accessRevoked)
      .on("disconnect", invalidate)
      .on("chat-ready", invalidate);
    return () => {
      socket
        .off("channels-changed", directoryChanged)
        .off("group-access-revoked", accessRevoked)
        .off("disconnect", invalidate)
        .off("chat-ready", invalidate);
    };
  }, [groupId, socket]);

  const load = async (filters: GroupMessageSearchFilters, cursor?: string) => {
    if (cursor && request.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(cursor ? "more" : "search");
    setError(undefined);
    setNotice(undefined);
    if (!cursor) setResults(undefined);
    try {
      let page: { items: Result[]; nextCursor: string | null };
      let allowed: Set<string> | undefined;
      if (groupId) {
        const { items, nextCursor, conversationIds } =
          await chatService.searchGroupMessages(
            groupId,
            filters,
            cursor,
            controller.signal,
          );
        allowed = new Set(conversationIds);
        page = {
          nextCursor,
          items: items.map(({ channelName, isGeneral, ...item }) => ({
            ...item,
            channel: isGeneral ? channelName : "#" + channelName,
          })),
        };
      } else {
        const { messages, nextCursor } = await chatService.searchMessages(
          conversation._id,
          filters.q,
          cursor,
          controller.signal,
        );
        page = {
          nextCursor,
          items: messages.map((message) => ({
            id: message._id,
            conversationId: message.conversationId,
            createdAt: message.createdAt,
            senderName: message.sender?.displayName ?? null,
            preview: message.content || message.attachment?.name || "",
          })),
        };
      }
      if (controller.signal.aborted) return;
      setResults((previous) => {
        const prior = cursor ? (previous?.items ?? []) : [];
        const items = new Map(
          prior
            .filter((item) => !allowed || allowed.has(item.conversationId))
            .map((item) => [item.id, item]),
        );
        for (const item of page.items) items.set(item.id, item);
        return {
          filters,
          nextCursor: page.nextCursor,
          items: [...items.values()],
        };
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        if (
          groupId &&
          isAxiosError(error) &&
          [403, 404].includes(error.response?.status ?? 0)
        )
          setResults(undefined);
        setError(errorMessage(error, "Couldn't search messages. Try again."));
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(undefined);
      }
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const q = input.trim();
    if (!q) return;
    if (from && until && from > until) {
      setError("Choose an end date on or after the start date.");
      return;
    }
    void load({
      q,
      senderId: members.some(({ _id }) => _id === senderId)
        ? senderId
        : undefined,
      from: dayBoundary(from),
      until: dayBoundary(until, true),
      hasAttachment: attachments ? true : undefined,
    });
  };

  const openMessage = async (item: Result) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setPending("context");
    try {
      const target =
        item.conversationId === conversation._id
          ? undefined
          : await chatService.fetchConversation(
              item.conversationId,
              controller.signal,
            );
      const context = await chatService.fetchMessageContext(
        item.conversationId,
        item.id,
        controller.signal,
      );
      if (!controller.signal.aborted) onSelect(context, target);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        isAxiosError(error) &&
        [403, 404].includes(error.response?.status ?? 0)
      ) {
        const channelUnavailable =
          error.response?.data?.message !==
          "Message not found in this conversation";
        setResults(
          (page) =>
            page && {
              ...page,
              items: page.items.filter((result) =>
                channelUnavailable
                  ? result.conversationId !== item.conversationId
                  : result.id !== item.id,
              ),
            },
        );
      }
      setError(errorMessage(error, "Couldn't open that message. Try again."));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(undefined);
      }
    }
  };

  return (
    <div className="space-y-4">
      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-2">
          <Label htmlFor="message-search-query">Word or phrase</Label>
          <div className="flex gap-2">
            <Input
              id="message-search-query"
              type="search"
              value={input}
              maxLength={160}
              autoComplete="off"
              onChange={(event) => setInput(event.target.value)}
            />
            <Button
              type="submit"
              disabled={!input.trim() || pending === "context"}
            >
              Search
            </Button>
          </div>
        </div>
        {groupId && (
          <fieldset className="space-y-2">
            <legend className="sr-only">Search filters</legend>
            <div className="space-y-1.5">
              <Label htmlFor="message-search-sender">Sender</Label>
              <select
                id="message-search-sender"
                value={
                  members.some(({ _id }) => _id === senderId) ? senderId : ""
                }
                onChange={(event) => setSenderId(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="">Anyone</option>
                {members.map((member) => (
                  <option key={member._id} value={member._id}>
                    {member.displayName || member.username || "Unknown sender"}
                    {member.username && member.displayName
                      ? " (@" + member.username + ")"
                      : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="message-search-start">From date</Label>
                <Input
                  id="message-search-start"
                  type="date"
                  value={from}
                  max={until || undefined}
                  onChange={(event) => setFrom(event.target.value)}
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="message-search-end">Through date</Label>
                <Input
                  id="message-search-end"
                  type="date"
                  value={until}
                  min={from || undefined}
                  onChange={(event) => setUntil(event.target.value)}
                />
              </div>
            </div>
            <label className="flex w-fit items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={attachments}
                onChange={(event) => setAttachments(event.target.checked)}
              />
              Has attachment
            </label>
          </fieldset>
        )}
      </form>

      {pending === "search" && (
        <p role="status" className="text-sm text-muted-foreground">
          Searching…
        </p>
      )}
      {pending === "context" && (
        <p role="status" className="text-sm text-muted-foreground">
          Opening message…
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {results && (
        <section aria-label="Search results" className="space-y-3">
          {results.items.length === 0 ? (
            <p
              role="status"
              className="break-words text-sm text-muted-foreground"
            >
              No messages found for “{results.filters.q}”.
            </p>
          ) : (
            <ul className="max-h-[42dvh] space-y-2 overflow-y-auto">
              {results.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void openMessage(item)}
                    disabled={!!pending}
                    className="w-full space-y-1 rounded-md border px-3 py-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                  >
                    <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <span className="min-w-0 truncate text-sm font-medium">
                        {item.channel && (
                          <span className="mr-2 text-muted-foreground">
                            {item.channel}
                          </span>
                        )}
                        {item.senderName || "Unknown sender"}
                      </span>
                      <time
                        dateTime={item.createdAt}
                        className="shrink-0 text-xs text-muted-foreground"
                      >
                        {dateTime.format(new Date(item.createdAt))}
                      </time>
                    </span>
                    <span className="line-clamp-2 break-words text-sm text-muted-foreground">
                      {item.preview}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {results.nextCursor && (
            <Button
              variant="outline"
              disabled={!!pending}
              onClick={() =>
                void load(results.filters, results.nextCursor ?? undefined)
              }
            >
              {pending === "more" ? "Loading…" : "Load more results"}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}

export default function MessageSearchDialog({
  conversation,
  onSelect,
}: {
  conversation: Conversation;
  onSelect: SearchSelection;
}) {
  const [open, setOpen] = useState(false);
  const [groupScope, setGroupScope] = useState(conversation.type === "group");
  const jumped = useRef(false);
  const accessToken = useAuthStore((state) => state.accessToken);
  const groupId =
    conversation.type === "group"
      ? (conversation.channel?.groupId ?? conversation._id)
      : undefined;

  return (
    <Dialog open={open && !!accessToken} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Search messages"
          title="Search messages"
          disabled={!accessToken}
        >
          <Search />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          if (jumped.current) event.preventDefault();
          jumped.current = false;
        }}
      >
        <DialogHeader>
          <DialogTitle>Search messages</DialogTitle>
          <DialogDescription>
            {groupId && groupScope
              ? "Find messages in the channels you can access in this group."
              : "Find a word or phrase in this conversation."}
          </DialogDescription>
        </DialogHeader>
        {groupId && (
          <div className="flex gap-2" role="group" aria-label="Search scope">
            <Button
              size="sm"
              variant={groupScope ? "secondary" : "ghost"}
              aria-pressed={groupScope}
              onClick={() => setGroupScope(true)}
            >
              All accessible channels
            </Button>
            <Button
              size="sm"
              variant={!groupScope ? "secondary" : "ghost"}
              aria-pressed={!groupScope}
              onClick={() => setGroupScope(false)}
            >
              This conversation
            </Button>
          </div>
        )}
        {open && accessToken && (
          <MessageSearch
            key={groupScope ? "group" : "conversation"}
            conversation={conversation}
            groupId={groupScope ? groupId : undefined}
            onSelect={(context, target) => {
              jumped.current = true;
              setOpen(false);
              onSelect(context, target);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
