import type { Conversation } from "@/types/chat";
import { Paperclip, Send, X } from "lucide-react";
import { useRef, useState } from "react";
import { useChatStore } from "@/stores/useChatStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import EmojiPicker from "./EmojiPicker";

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

const MessageInput = ({ selectedConvo }: { selectedConvo: Conversation }) => {
  const queueMessage = useChatStore((state) => state.queueMessage);
  const [value, setValue] = useState("");
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  return (
    <form
      className="space-y-2 bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim() && !file) return;
        queueMessage(selectedConvo, value, file);
        setValue("");
        setFile(undefined);
        setFileError("");
      }}
    >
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
        <div className="relative min-w-0 flex-1">
          <Input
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
          disabled={!value.trim() && !file}
        >
          <Send className="size-4" />
        </Button>
      </div>
    </form>
  );
};

export default MessageInput;
