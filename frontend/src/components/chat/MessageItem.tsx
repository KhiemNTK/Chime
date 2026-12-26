import { useMessageRead } from "@/hooks/useMessageRead";
import { useMessageReceiptStore, mergeMessageReceipts } from "@/stores/useMessageReceiptStore";
import { cn, formatMessageTime } from "@/lib/utils";
import type { Conversation, Message, Participant } from "@/types/chat";
import UserAvatar from "./UserAvatar";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import MessageAttachment from "./MessageAttachment";
import MessageActions from "./MessageActions";
import { Link } from "react-router";
import { FileText } from "lucide-react";

interface MessageItemProps {
  message: Message;
  index: number;
  messages: Message[];
  selectedConvo: Conversation;
  onReply: (message: Message) => void;
  onOpenContext: (messageId: string) => void;
}

const MessageItem = ({
  message,
  index,
  messages,
  selectedConvo,
  onReply,
  onOpenContext,
}: MessageItemProps) => {
  const readRef = useMessageRead(message);
  const liveReceipt = useMessageReceiptStore((state) => state.receipts[message._id]);
  const receipt = liveReceipt ? mergeMessageReceipts(message.receipts, liveReceipt) : message.receipts;
  const readBy = receipt?.readBy.filter((id) => id !== message.senderId) ?? [];
  const deliveredTo = receipt?.deliveredTo.filter((id) => id !== message.senderId) ?? [];
  const legacyRead = message._id === selectedConvo.lastMessage?._id && (selectedConvo.seenBy ?? []).some(
    (reader) => (typeof reader === "string" ? reader : reader._id) !== message.senderId,
  );
  const status = readBy.length || legacyRead ? "Read" : deliveredTo.length ? "Delivered" : "Sent";
  // messages is ordered newest at index 0, oldest at the end.
  const prev = index + 1 < messages.length ? messages[index + 1] : undefined; // older message
  const next = index > 0 ? messages[index - 1] : undefined; // newer message

  const isShowTime =
    !prev ||
    new Date(message.createdAt).getTime() - new Date(prev.createdAt).getTime() >
      300000; // 5 minutes

  const nextIsShowTime =
    !!next &&
    new Date(next.createdAt).getTime() - new Date(message.createdAt).getTime() >
      300000;

  const isGroupBreak =
    !next || next.senderId !== message.senderId || nextIsShowTime;

  const participant = selectedConvo.participants.find(
    (p: Participant) => p._id.toString() === message.senderId.toString(),
  );
  const reply = message.replyTo;

  return (
    <div ref={readRef} className="flex flex-col w-full">
      {/* time */}
      {isShowTime && (
        <span className="flex justify-center text-xs text-muted-foreground px-1">
          {formatMessageTime(new Date(message.createdAt))}
        </span>
      )}

      <div
        className={cn(
          "flex gap-2 message-bounce mt-1",
          message.isOwn ? "justify-end" : "justify-start",
        )}
      >
        {/* avatar */}
        {!message.isOwn && (
          <div className="w-8">
            {isGroupBreak && (
              <UserAvatar
                type="chat"
                name={
                  participant?.displayName ||
                  message.sender?.displayName ||
                  "Unknown sender"
                }
                avatarUrl={
                  participant?.avatarUrl ??
                  message.sender?.avatarUrl ??
                  undefined
                }
              />
            )}
          </div>
        )}

        {/* Message */}
        <div
          className={cn(
            "max-w-xs lg:max-w-md space-y-1 flex flex-col",
            message.isOwn ? "items-end" : "items-start",
          )}
        >
          <div className="flex max-w-full items-center gap-1">
            {message.isOwn && (
              <MessageActions message={message} onReply={onReply} />
            )}
            <Card
              className={cn(
                "min-w-0 gap-2 p-3",
                message.isOwn
                  ? "chat-bubble-sent border-0"
                  : "chat-bubble-received",
              )}
            >
              {message.deletedAt ? (
                <p className="text-sm italic opacity-75">Message deleted</p>
              ) : (
                <>
                  {reply && (
                    <button
                      type="button"
                      onClick={() => onOpenContext(reply._id)}
                      aria-label="Open original message"
                      className="min-w-0 rounded border-l-2 border-primary bg-background/40 px-2 py-1 text-left"
                    >
                      <span className="block text-xs font-medium">
                        {selectedConvo.participants.find(
                          ({ _id }) => _id === reply.senderId,
                        )?.displayName || "Original message"}
                      </span>
                      <span className="line-clamp-2 wrap-break-words text-xs">
                        {reply.preview}
                      </span>
                    </button>
                  )}
                  {message.content && (
                    <p className="text-sm leading-relaxed wrap-break-words">
                      {message.content}
                    </p>
                  )}
                  {message.attachment && (
                    <MessageAttachment
                      attachment={message.attachment}
                      conversationId={message.conversationId}
                      messageId={message._id}
                    />
                  )}
                  {message.sharedPostId && (
                    <Link className="flex items-center gap-2 rounded-md border bg-background/40 px-3 py-2 text-sm font-medium hover:bg-accent" to={`/feed/${message.sharedPostId}`}>
                      <FileText className="size-4" /> Open shared post
                    </Link>
                  )}
                  {message.editedAt && (
                    <span className="text-xs opacity-75">Edited</span>
                  )}
                </>
              )}
            </Card>
            {!message.isOwn && (
              <MessageActions message={message} onReply={onReply} />
            )}
          </div>

          {/* seen/ delivered */}
          {message.isOwn && !message.deletedAt && (
              <Badge
                title={readBy.length ? `Read by ${readBy.length}` : deliveredTo.length ? `Received by ${deliveredTo.length}` : "Saved by server"}
                variant="outline"
                className={cn(
                  "text-xs px-1.5 py-0.5 h-4 border-0",
                  status === "Read"
                    ? "bg-primary/20 text-primary"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {status}
              </Badge>
            )}
        </div>
      </div>
    </div>
  );
};

export default MessageItem;
