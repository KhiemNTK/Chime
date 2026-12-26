import { useConversationPermissions } from "@/hooks/useConversationPermissions";
import type { Conversation, Message } from "@/types/chat";
import { AtSign, Paperclip, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { messagePreview } from "@/lib/chat.utils";
import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import EmojiPicker from "./EmojiPicker";
import ScheduledMessagesDialog from "./ScheduledMessagesDialog";

const maxContentLength = 2000;
const maxAttachmentSize = 10 * 1024 * 1024;
const attachmentExtensions = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "pdf",
  "txt",
  "zip",
];

const MessageInput = ({
  selectedConvo,
  replyingTo,
  onClearReply,
}: {
  selectedConvo: Conversation;
  replyingTo?: Message;
  onClearReply: () => void;
}) => {
  const permissions = useConversationPermissions();
  const onlineSession = useAuthStore((state) => !!state.accessToken);
  const queueMessage = useChatStore((state) => state.queueMessage);
  const currentUserId = useAuthStore((state) => state.user?._id);
  const mentionable = selectedConvo.participants.filter(({ _id, username }) =>
    _id !== currentUserId && !!username && /^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u.test(username),
  );
  const [value, setValue] = useState("");
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLInputElement>(null);
  const replyId = replyingTo?._id;

  useEffect(() => {
    if (replyId) messageInput.current?.focus();
  }, [replyId]);

  return (
    <form
      className="space-y-2 bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (onlineSession && !permissions.sendMessage) return;
        if ((!value.trim() && !file) || replyingTo?.deletedAt) return;
        if (!queueMessage(selectedConvo, value, file, replyId)) return;
        setValue("");
        setFile(undefined);
        setFileError("");
        onClearReply();
      }}
    >
      {replyingTo && (
        <div className="flex items-center justify-between gap-2 rounded-md border-l-2 border-primary bg-muted px-2 py-1">
          <div className="min-w-0">
            <p className="text-xs font-medium">
              Replying to{" "}
              {selectedConvo.participants.find(
                ({ _id }) => _id === replyingTo.senderId,
              )?.displayName ||
                replyingTo.sender?.displayName ||
                "a message"}
            </p>
            <p className="truncate text-sm text-muted-foreground">
              {messagePreview(replyingTo)}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Cancel reply"
            onClick={onClearReply}
          >
            <X />
          </Button>
        </div>
      )}
      {file && (
        <div className="flex w-fit max-w-full items-center gap-2 rounded-md bg-muted px-2 text-sm">
          <span className="truncate">{file.name}</span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Remove attachment"
            onClick={() => setFile(undefined)}
          >
            <X />
          </Button>
        </div>
      )}
      {fileError && (
        <p className="text-sm text-destructive" role="alert">
          {fileError}
        </p>
      )}
      <div className="flex items-center gap-2">
        <input
          type="file"
          hidden
          aria-label="Attachment file"
          ref={fileInput}
          accept={attachmentExtensions
            .map((extension) => `.${extension}`)
            .join(",")}
          onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (!selected) return;
            if (!selected.size || selected.size > maxAttachmentSize) {
              setFileError("Choose a file between 1 byte and 10 MB.");
              return;
            }
            if (
              !attachmentExtensions.includes(
                selected.name.split(".").at(-1)?.toLowerCase() ?? "",
              )
            ) {
              setFileError("This file type is not supported.");
              return;
            }
            setFile(selected);
            setFileError("");
          }}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Attach a file"
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip />
        </Button>
        {selectedConvo.type === "group" && mentionable.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Mention someone"><AtSign /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="max-h-60 overflow-y-auto" onCloseAutoFocus={(event) => {
              event.preventDefault();
              messageInput.current?.focus();
            }}>
              {mentionable.map(({ _id, username, displayName }) => (
                <DropdownMenuItem key={_id} onSelect={() => setValue((draft) => {
                  const next = `${draft.trimEnd()}${draft.trimEnd() ? " " : ""}@${username} `;
                  return next.length <= maxContentLength ? next : draft;
                })}>
                  {displayName} <span className="text-muted-foreground">@{username}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="relative min-w-0 flex-1">
          <Input
            ref={messageInput}
            aria-label="Message"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.nativeEvent.isComposing)
                event.preventDefault();
            }}
            maxLength={maxContentLength}
            placeholder="Messaging..."
            className="pr-12"
          />
          <div className="absolute inset-y-0 right-2 flex items-center">
            <EmojiPicker
              onChange={(emoji) =>
                setValue((draft) =>
                  draft.length + emoji.length <= maxContentLength
                    ? draft + emoji
                    : draft,
                )
              }
            />
          </div>
        </div>
        <Button
          type="submit"
          aria-label="Send message"
          className="bg-gradient-chat"
          disabled={(onlineSession && !permissions.sendMessage) || (!value.trim() && !file) || !!replyingTo?.deletedAt}
        >
          <Send className="size-4" />
        </Button>
        <ScheduledMessagesDialog
          conversationId={selectedConvo._id}
          draft={value}
          replyToId={replyId}
          disabledReason={!permissions.scheduleMessage ? "Scheduling is unavailable in this conversation." : file ? "Remove the attachment to schedule this draft." : replyingTo?.deletedAt ? "The original message was deleted." : undefined}
          onScheduled={() => {
            setValue("");
            setFileError("");
            onClearReply();
          }}
        />
      </div>
    </form>
  );
};

export default MessageInput;
