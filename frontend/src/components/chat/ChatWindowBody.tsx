import { useChatStore } from "@/stores/useChatStore";
import ChatWelcomeScreen from "./ChatWelcomeScreen";
import MessageItem from "./MessageItem";
import { useLayoutEffect, useRef } from "react";
import InfiniteScroll from "react-infinite-scroll-component";
import { Button } from "@/components/ui/button";
import type { Message } from "@/types/chat";

const ChatWindowBody = ({ onReply, onOpenContext }: {
  onReply: (message: Message) => void;
  onOpenContext: (messageId: string) => void;
}) => {
  const {
    activeConversationId,
    conversations,
    messages: allMessages,
    outgoingMessages,
    fetchMessages,
    retryMessage,
    dismissFailedMessage,
  } = useChatStore();
  const messages = allMessages[activeConversationId!]?.items ?? [];
  const pendingMessages = Object.values(outgoingMessages).filter(
    (message) => message.conversationId === activeConversationId,
  );
  const reversedMessages = [...messages].reverse();
  const hasMore = allMessages[activeConversationId!]?.hasMore ?? false;
  const selectedConvo = conversations.find((c) => c._id === activeConversationId);
  const key = `chat-scroll-${activeConversationId}`;

  // ref
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const latestMessage = reversedMessages[0];
  const lastMessageStatus = latestMessage && selectedConvo?.seenBy?.some((reader) => {
    const readerId = typeof reader === "string" ? reader : reader._id;
    return readerId !== latestMessage.senderId;
  }) ? "seen" : "delivered";

  // scroll to bottom when load convo or new message is added
  useLayoutEffect(() => {
    if (!messagesEndRef.current) return;

    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeConversationId, messages.length, pendingMessages.length]);

  const fetchMoreMessages = async () => {
    if (!activeConversationId) {
      return;
    }

    try {
      await fetchMessages(activeConversationId);
    } catch (error) {
      console.error("Error when fetching more messages", error);
    }
  };

  const handleScrollSave = () => {
    const container = containerRef.current;
    if (!container || !activeConversationId) {
      return;
    }

    sessionStorage.setItem(
      key,
      JSON.stringify({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
      })
    );
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const item = sessionStorage.getItem(key);

    if (item) {
      const { scrollTop } = JSON.parse(item);
      requestAnimationFrame(() => {
        container.scrollTop = scrollTop;
      });
    }
  }, [messages.length, key]);

  if (!selectedConvo) {
    return <ChatWelcomeScreen />;
  }

  if (!messages.length && !pendingMessages.length) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground ">
        No messages yet.
      </div>
    );
  }

  return (
    <div className="p-4 bg-primary-foreground h-full flex flex-col overflow-hidden">
      <div
        id="scrollableDiv"
        ref={containerRef}
        onScroll={handleScrollSave}
        className="flex flex-col-reverse overflow-y-auto overflow-x-hidden beautiful-scrollbar"
      >
        <div ref={messagesEndRef}></div>
        {pendingMessages.length > 0 && (
          <div className="flex flex-col items-end gap-3 pt-2" aria-live="polite">
            {pendingMessages.map((message) => (
              <div key={message.clientMessageId} className="flex max-w-xs flex-col items-end gap-1 lg:max-w-md">
                <div className="chat-bubble-sent wrap-break-word rounded-lg px-3 py-2 text-sm opacity-80">
                  {message.content && <p>{message.content}</p>}
                  {message.file && <p className="break-all">{message.file.name}</p>}
                </div>
                {message.status === "sending" ? (
                  <span role="status" className="text-xs text-muted-foreground">
                    {message.file && !message.attachmentId
                      ? `Uploading… ${message.uploadProgress ?? 0}%`
                      : "Sending…"}
                  </span>
                ) : message.status === "saving" || message.status === "queued" ? (
                  <span role="status" className="text-xs text-muted-foreground">
                    {message.status === "saving" ? "Saving on this device…" : "Queued for delivery"}
                  </span>
                ) : (
                  <>
                    <span className="text-right text-xs text-destructive">{message.error ?? "Failed to send"}</span>
                    <div className="flex gap-1">
                      <Button type="button" variant="ghost" size="xs" onClick={() => dismissFailedMessage(message.clientMessageId)}>Dismiss</Button>
                      <Button type="button" variant="outline" size="xs" onClick={() => retryMessage(message.clientMessageId)}>Retry</Button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        <InfiniteScroll
          dataLength={messages.length}
          next={fetchMoreMessages}
          hasMore={hasMore}
          scrollableTarget="scrollableDiv"
          loader={<p>Loading...</p>}
          inverse={true}
          style={{
            display: "flex",
            flexDirection: "column-reverse",
            overflow: "visible",
          }}
        >
          {reversedMessages.map((message, index) => (
            <MessageItem
              key={message._id ?? index}
              message={message}
              index={index}
              messages={reversedMessages}
              selectedConvo={selectedConvo}
              lastMessageStatus={lastMessageStatus}
              onReply={onReply}
              onOpenContext={onOpenContext}
            />
          ))}
        </InfiniteScroll>
      </div>
    </div>
  );
};

export default ChatWindowBody;
