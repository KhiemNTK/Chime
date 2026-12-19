import type { Conversation } from "@/types/chat";
import { Send } from "lucide-react";
import { useState } from "react";
import { useChatStore } from "@/stores/useChatStore";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import EmojiPicker from "./EmojiPicker";

const maxContentLength = 2000;

const MessageInput = ({ selectedConvo }: { selectedConvo: Conversation }) => {
  const queueMessage = useChatStore((state) => state.queueMessage);
  const [value, setValue] = useState("");

  return (
    <form
      className="flex min-h-14 items-center gap-2 bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim()) return;
        queueMessage(selectedConvo, value);
        setValue("");
      }}
    >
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
        disabled={!value.trim()}
      >
        <Send className="size-4" />
      </Button>
    </form>
  );
};

export default MessageInput;
