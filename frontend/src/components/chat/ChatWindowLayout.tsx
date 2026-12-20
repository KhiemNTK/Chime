import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import ChatWelcomeScreen from "./ChatWelcomeScreen";
import { SidebarInset } from "@/components/ui/sidebar";
import ChatWindowHeader from "./ChatWindowHeader";
import ChatWindowBody from "./ChatWindowBody";
import MessageInput from "./MessageInput";
import { useEffect, useState } from "react";
import ChatWindowSkeleton from "@/components/skeleton/ChatWindowSkeleton";
import MessageContextView from "./MessageContextView";
import type { Conversation, MessageContext } from "@/types/chat";

const ActiveChatWindow = ({ conversation }: { conversation: Conversation }) => {
  const messagePage = useChatStore((state) => state.messages[conversation._id]);
  const loading = useChatStore((state) => state.messageLoading);
  const markAsSeen = useChatStore((state) => state.markAsSeen);
  const userId = useAuthStore((state) => state.user?._id);
  const [context, setContext] = useState<MessageContext | null>(null);

  const lastMessage = messagePage?.items.at(-1);
  const unreadCount = userId ? (conversation.unreadCounts?.[userId] ?? 0) : 0;
  const alreadySeen = conversation.seenBy?.some(
    (reader) => (typeof reader === "string" ? reader : reader._id) === userId,
  );
  const visibleMessageId =
    !context &&
    !loading &&
    userId &&
    lastMessage &&
    lastMessage._id === conversation.lastMessage?._id &&
    (unreadCount > 0 || (!lastMessage.isOwn && !alreadySeen))
      ? lastMessage._id
      : undefined;

  useEffect(() => {
    if (visibleMessageId) {
      void markAsSeen(conversation._id, visibleMessageId);
    }
  }, [conversation._id, markAsSeen, visibleMessageId]);

  if (loading && !messagePage && !context) {
    return <ChatWindowSkeleton />;
  }

  return (
    <SidebarInset className="flex flex-col h-full flex-1 overflow-hidden rounded-sm shadow-md">
      {/* Header */}
      <ChatWindowHeader chat={conversation} onShowContext={setContext} />

      {/* Body */}
      <div className="flex-1 overflow-y-auto bg-primary-foreground">
        {context ? (
          <MessageContextView
            conversation={conversation}
            context={context}
            onBack={() => setContext(null)}
          />
        ) : (
          <ChatWindowBody />
        )}
      </div>

      {/* Footer */}
      <div hidden={!!context}>
        <MessageInput selectedConvo={conversation} />
      </div>
    </SidebarInset>
  );
};

const ChatWindowLayout = () => {
  const conversation = useChatStore((state) =>
    state.conversations.find(({ _id }) => _id === state.activeConversationId),
  );
  return conversation ? (
    <ActiveChatWindow key={conversation._id} conversation={conversation} />
  ) : (
    <ChatWelcomeScreen />
  );
};

export default ChatWindowLayout;
