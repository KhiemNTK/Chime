import { cn, formatMessageTime } from "@/lib/utils";
import type { Conversation, Message, Participant } from "@/types/chat";
import UserAvatar from "./UserAvatar";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import MessageAttachment from "./MessageAttachment";

interface MessageItemProps {
  message: Message;
  index: number;
  messages: Message[];
  selectedConvo: Conversation;
  lastMessageStatus?: "delivered" | "seen";
}

const MessageItem = ({
  message,
  index,
  messages,
  selectedConvo,
  lastMessageStatus,
}: MessageItemProps) => {
  // messages is ordered newest at index 0, oldest at the end.
  const prev = index + 1 < messages.length ? messages[index + 1] : undefined; // older message
  const next = index > 0 ? messages[index - 1] : undefined; // newer message

  const isShowTime =
    !prev ||
    new Date(message.createdAt).getTime() -
      new Date(prev.createdAt).getTime() >
      300000; // 5 minutes

  const nextIsShowTime =
    !!next &&
    new Date(next.createdAt).getTime() -
      new Date(message.createdAt).getTime() >
      300000;

  const isGroupBreak = !next || next.senderId !== message.senderId || nextIsShowTime;

  const participant = selectedConvo.participants.find(
    (p: Participant) => p._id.toString() === message.senderId.toString()
  );

  return (
    <div className="flex flex-col w-full">
      {/* time */}
      {isShowTime && (
        <span className="flex justify-center text-xs text-muted-foreground px-1">
          {formatMessageTime(new Date(message.createdAt))}
        </span>
      )}

      <div
        className={cn(
          "flex gap-2 message-bounce mt-1",
          message.isOwn ? "justify-end" : "justify-start"
        )}
      >
        {/* avatar */}
        {!message.isOwn && (
          <div className="w-8">
            {isGroupBreak && (
              <UserAvatar
                type="chat"
                name={participant?.displayName || message.sender?.displayName || "Unknown sender"}
                avatarUrl={participant?.avatarUrl ?? message.sender?.avatarUrl ?? undefined}
              />
            )}
          </div>
        )}

        {/* Message */}
        <div
          className={cn(
            "max-w-xs lg:max-w-md space-y-1 flex flex-col",
            message.isOwn ? "items-end" : "items-start"
          )}
        >
          <Card
            className={cn(
              "p-3",
              message.isOwn ? "chat-bubble-sent border-0" : "chat-bubble-received"
            )}
          >
            {message.content && <p className="text-sm leading-relaxed wrap-break-words">{message.content}</p>}
            {message.attachment && (
              <MessageAttachment
                attachment={message.attachment}
                conversationId={message.conversationId}
                messageId={message._id}
              />
            )}
          </Card>

          {/* seen/ delivered */}
          {lastMessageStatus && message.isOwn && message._id === selectedConvo.lastMessage?._id && (
            <Badge
              variant="outline"
              className={cn(
                "text-xs px-1.5 py-0.5 h-4 border-0",
                lastMessageStatus === "seen"
                  ? "bg-primary/20 text-primary"
                  : "bg-muted text-muted-foreground"
              )}
            >
              {lastMessageStatus === "seen" ? "Seen" : "Sent"}
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
};

export default MessageItem;
