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
import type { MessageContext, MessageSearchPage } from "@/types/chat";

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const errorMessage = (error: unknown, fallback: string) =>
  (isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message) ||
  fallback;

function MessageSearch({
  conversationId,
  onSelect,
}: {
  conversationId: string;
  onSelect: (context: MessageContext) => void;
}) {
  const [input, setInput] = useState("");
  const [results, setResults] = useState<
    MessageSearchPage & { query: string }
  >();
  const [pending, setPending] = useState<"search" | "more" | "context">();
  const [error, setError] = useState<string>();
  const request = useRef<{
    controller: AbortController;
    query?: string;
  } | null>(null);

  useEffect(() => () => request.current?.controller.abort(), []);

  const load = async (query: string, cursor?: string) => {
    const current = request.current;
    if (!query || (current && (cursor || current.query === query))) return;
    current?.controller.abort();

    const controller = new AbortController();
    request.current = { controller, query: cursor ? undefined : query };
    setPending(cursor ? "more" : "search");
    setError(undefined);
    if (!cursor) setResults(undefined);
    try {
      const page = await chatService.searchMessages(
        conversationId,
        query,
        cursor,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setResults((previous) => {
        const messages =
          cursor && previous?.query === query ? previous.messages : [];
        const byId = new Map(messages.map((message) => [message._id, message]));
        for (const message of page.messages) byId.set(message._id, message);
        return {
          query,
          nextCursor: page.nextCursor,
          messages: [...byId.values()],
        };
      });
    } catch (error) {
      if (!controller.signal.aborted)
        setError(errorMessage(error, "Couldn't search messages. Try again."));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(undefined);
      }
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void load(input.trim());
  };

  const openMessage = async (messageId: string) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = { controller };
    setError(undefined);
    setPending("context");
    try {
      const context = await chatService.fetchMessageContext(
        conversationId,
        messageId,
        controller.signal,
      );
      if (!controller.signal.aborted) onSelect(context);
    } catch (error) {
      if (!controller.signal.aborted)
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
      <form className="space-y-2" onSubmit={submit}>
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
          <Button type="submit" disabled={!input.trim()}>
            Search
          </Button>
        </div>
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
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {results && (
        <section aria-label="Search results" className="space-y-3">
          {results.messages.length === 0 ? (
            <p
              role="status"
              className="break-words text-sm text-muted-foreground"
            >
              No messages found for “{results.query}”.
            </p>
          ) : (
            <ul className="max-h-[48dvh] space-y-2 overflow-y-auto">
              {results.messages.map((message) => (
                <li key={message._id}>
                  <button
                    type="button"
                    onClick={() => void openMessage(message._id)}
                    disabled={!!pending}
                    className="w-full space-y-1 rounded-md border px-3 py-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                  >
                    <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <span className="min-w-0 truncate text-sm font-medium">
                        {message.sender?.displayName || "Unknown sender"}
                      </span>
                      <time
                        dateTime={message.createdAt}
                        className="shrink-0 text-xs text-muted-foreground"
                      >
                        {dateTime.format(new Date(message.createdAt))}
                      </time>
                    </span>
                    <span className="line-clamp-2 break-words text-sm text-muted-foreground">
                      {message.content || message.attachment?.name}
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
                void load(results.query, results.nextCursor ?? undefined)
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
  conversationId,
  onSelect,
}: {
  conversationId: string;
  onSelect: (context: MessageContext) => void;
}) {
  const [open, setOpen] = useState(false);
  const jumped = useRef(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Search messages"
          title="Search messages"
        >
          <Search />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (jumped.current) event.preventDefault();
          jumped.current = false;
        }}
      >
        <DialogHeader>
          <DialogTitle>Search messages</DialogTitle>
          <DialogDescription>
            Find a word or phrase in this conversation.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <MessageSearch
            conversationId={conversationId}
            onSelect={(context) => {
              jumped.current = true;
              setOpen(false);
              onSelect(context);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
