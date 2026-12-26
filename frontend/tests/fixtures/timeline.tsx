import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import VirtualMessageList from "@/components/chat/VirtualMessageList";
import ChatWindowBody from "@/components/chat/ChatWindowBody";
import MessageContextView from "@/components/chat/MessageContextView";
import MessageItem from "@/components/chat/MessageItem";
import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import { chatService } from "@/services/chatService";
import { chatSyncCache } from "@/lib/chatSyncCache";
import type { Conversation, Message } from "@/types/chat";
import "@/index.css";

const query = new URLSearchParams(location.search);
const mode = query.get("mode") ?? "virtual";
const count = Math.min(
  20_000,
  Math.max(100, Number(query.get("count") ?? 1000)),
);
const userId = "000000000000000000000001";
const conversationId = "000000000000000000000010";
const idFor = (n: number) => n.toString(16).padStart(24, "0");
const messageFor = (n: number): Message => ({
  _id: idFor(100_000 + n),
  conversationId,
  sequence: n,
  senderId: n % 2 ? userId : "000000000000000000000002",
  isOwn: Math.abs(n % 2) === 1,
  content:
    `Message ${n}. ` +
    "Variable height message content. ".repeat(Math.abs(n % 7)),
  createdAt: new Date(1_700_000_000_000 + n * 10_000).toISOString(),
  revision: 0,
  sender: { _id: userId, displayName: "Fixture user", avatarUrl: null },
});
let dataset = Array.from({ length: count }, (_, i) => messageFor(i + 1));
if (query.has("image"))
  dataset[count - 2] = {
    ...dataset[count - 2],
    attachment: {
      _id: idFor(9999),
      name: "slow-image.svg",
      contentType: "image/svg+xml",
      size: 256,
    },
  };
const conversation: Conversation = {
  _id: conversationId,
  type: "group",
  group: { name: "Timeline fixture", createdBy: userId },
  participants: [
    {
      _id: userId,
      displayName: "Fixture user",
      joinedAt: new Date().toISOString(),
    },
  ],
  seenBy: [],
  unreadCounts: {},
  lastMessage: null,
  lastMessageAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
useAuthStore.setState({
  user: {
    _id: userId,
    username: "fixture",
    displayName: "Fixture user",
    email: "fixture@example.test",
  },
  accessToken: null,
});
const initialCount = Math.min(
  count,
  Math.max(50, Math.min(500, Number(query.get("window") ?? 100))),
);
useChatStore.setState({
  conversations: [conversation],
  activeConversationId: conversationId,
  messages: {
    [conversationId]: {
      items: dataset.slice(-initialCount),
      nextCursor: dataset[count - initialCount]._id,
      hasMore: count > initialCount,
    },
  },
});

const requests: string[] = [];
let blocked = false;
chatService.fetchMessages = async (
  _id,
  cursor,
  direction = "older",
  signal,
) => {
  requests.push(direction);
  await new Promise((resolve) => setTimeout(resolve, 80));
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (blocked) throw new Error("Fixture transport unavailable");
  const index = cursor
    ? dataset.findIndex((message) => message._id === cursor)
    : dataset.length;
  const page =
    direction === "newer"
      ? dataset.slice(index + 1, index + 51)
      : dataset.slice(Math.max(0, index - 50), index);
  const more = direction === "newer" ? index + 51 < dataset.length : index > 50;
  return {
    messages: page,
    cursor: more
      ? direction === "newer"
        ? page.at(-1)!._id
        : page[0]._id
      : null,
  };
};
chatService.getAttachmentUrl = async () => "/slow-image.svg";

export interface TimelineFixture {
  readyMs: number;
  requests: string[];
  append: () => void;
  prepend: () => void;
  block: (value: boolean) => void;
  load: (direction: "older" | "newer" | "latest") => Promise<void>;
  sync: (mode: "snapshot" | "delta") => Promise<void>;
  window: () => {
    count: number;
    newer: string | null | undefined;
    older: string | null | undefined;
    consecutive: boolean;
    last: number | undefined;
  };
}
declare global {
  interface Window {
    timelineFixture: TimelineFixture;
  }
}
const noop = () => {};
const started = performance.now();
window.timelineFixture = {
  readyMs: 0,
  requests,
  append: noop,
  prepend: noop,
  block: (value) => {
    blocked = value;
  },
  load: async (direction) => {
    useAuthStore.setState({ accessToken: "fixture-token" });
    const request = useChatStore
      .getState()
      .fetchMessages(conversationId, direction);
    useAuthStore.setState({ accessToken: null });
    await request;
  },
  sync: async (mode) => {
    await chatSyncCache.put(
      {
        userId,
        conversationId,
        cursor: `v1:${conversationId}:1`,
        conversation,
        messages: dataset.slice(-50),
        nextHistoryCursor: dataset.at(-50)!._id,
        savedAt: Date.now(),
        lastAccessedAt: Date.now(),
      },
      () => true,
    );
    chatService.syncConversation = async () => ({
      mode,
      cursor: `v1:${conversationId}:2`,
      hasMore: false,
      stateChanged: false,
      conversation: {
        ...conversation,
        messageSequence: dataset.at(-1)!.sequence,
      },
      messages: mode === "snapshot" ? dataset.slice(-50) : dataset.slice(-1),
      updates: [],
      receipts: [],
      nextHistoryCursor: dataset.at(-50)!._id,
    });
    useAuthStore.setState({ accessToken: "fixture-token" });
    await useChatStore.getState().syncConversation(conversationId);
    useAuthStore.setState({ accessToken: null });
  },
  window: () => {
    const page = useChatStore.getState().messages[conversationId];
    return {
      count: page.items.length,
      newer: page.newerCursor,
      older: page.nextCursor,
      last: page.items.at(-1)?.sequence,
      consecutive: page.items.every(
        (item, index) =>
          !index || item.sequence === (page.items[index - 1].sequence ?? 0) + 1,
      ),
    };
  },
};

export function Fixture() {
  const [messages, setMessages] = useState(dataset);
  const [mounted, setMounted] = useState(true);
  useEffect(() => {
    window.timelineFixture.append = () => {
      const next = messageFor((dataset.at(-1)?.sequence ?? 0) + 1);
      dataset = [...dataset, next];
      if (mode === "chat") void useChatStore.getState().addMessage(next);
      else setMessages((current) => [...current, next]);
    };
    window.timelineFixture.prepend = () =>
      setMessages((current) => [
        ...Array.from({ length: 50 }, (_, i) =>
          messageFor((current[0].sequence ?? 0) - 50 + i),
        ),
        ...current,
      ]);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        window.timelineFixture.readyMs = performance.now() - started;
      }),
    );
  }, []);
  const middle = Math.floor(count / 2);
  return (
    <main className="flex h-screen flex-col bg-primary-foreground">
      <div className="flex shrink-0 gap-4 p-2">
        <span>Timeline test fixture</span>
        <button onClick={() => setMounted((value) => !value)}>
          Toggle timeline
        </button>
        <button onClick={() => window.timelineFixture.append()}>
          Append message
        </button>
        <button onClick={() => window.timelineFixture.prepend()}>
          Prepend messages
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {mounted && (
          <>
            {mode === "baseline" ? (
              <div
                data-testid="message-timeline"
                className="h-full overflow-auto"
                tabIndex={0}
              >
                {messages.map((message, index) => (
                  <div className="px-4 py-1" key={message._id}>
                    <MessageItem
                      message={message}
                      olderMessage={messages[index - 1]}
                      newerMessage={messages[index + 1]}
                      selectedConvo={conversation}
                      onReply={noop}
                      onOpenContext={noop}
                    />
                  </div>
                ))}
              </div>
            ) : mode === "chat" ? (
              <ChatWindowBody onReply={noop} onOpenContext={noop} />
            ) : mode === "context" ? (
              <MessageContextView
                conversation={conversation}
                context={{
                  anchorId: dataset[middle]._id,
                  messages: dataset.slice(middle - 12, middle + 13),
                  olderCursor: dataset[middle - 12]._id,
                  newerCursor: dataset[middle + 12]._id,
                }}
                onBack={noop}
                onReply={noop}
                onOpenContext={noop}
              />
            ) : (
              <VirtualMessageList
                conversation={conversation}
                messages={messages}
                positionKey="fixture:virtual"
                onLoad={async () => {}}
                onReply={noop}
                onOpenContext={noop}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Fixture />
  </BrowserRouter>,
);
