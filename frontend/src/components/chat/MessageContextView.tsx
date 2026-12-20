import { useLayoutEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import { applyMessageUpdates } from "@/lib/chat.utils";
import type { Conversation, Message, MessageContext } from "@/types/chat";
import MessageItem from "./MessageItem";

export default function MessageContextView({
  conversation,
  context,
  onBack,
  onReply,
  onOpenContext,
}: {
  conversation: Conversation;
  context: MessageContext;
  onBack: () => void;
  onReply: (message: Message) => void;
  onOpenContext: (messageId: string) => void;
}) {
  const userId = useAuthStore((state) => state.user?._id);
  const anchor = useRef<HTMLDivElement>(null);
  const updates = useChatStore((state) => state.messageUpdates);
  const messages = context.messages.map((message) => ({
    ...applyMessageUpdates(message, updates),
    isOwn: message.senderId === userId,
  }));
  const newestFirst = [...messages].reverse();

  useLayoutEffect(() => {
    anchor.current?.scrollIntoView({ block: "center" });
    anchor.current?.focus({ preventScroll: true });
  }, [context]);

  return (
    <section
      aria-label="Message context"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex items-center justify-between gap-2 border-b bg-background px-4 py-2">
        <h3 className="text-sm font-medium">Message context</h3>
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft />
          Back to chat
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {messages.map((message, index) => {
          const selected = message._id === context.anchorId;
          return (
            <div
              key={message._id}
              className={cn(
                selected &&
                  "rounded-lg bg-primary/10 p-2 ring-1 ring-primary/50",
              )}
              ref={selected ? anchor : undefined}
              tabIndex={selected ? -1 : undefined}
              aria-label={selected ? "Selected message" : undefined}
            >
              {selected && (
                <span className="block text-sm font-medium text-primary">
                  Selected message
                </span>
              )}
              <MessageItem
                message={message}
                index={messages.length - 1 - index}
                messages={newestFirst}
                selectedConvo={conversation}
                onReply={onReply}
                onOpenContext={onOpenContext}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
