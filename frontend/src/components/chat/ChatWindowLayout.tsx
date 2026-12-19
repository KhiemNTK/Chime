import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import ChatWelcomeScreen from "./ChatWelcomeScreen";
import { SidebarInset } from "../ui/sidebar";
import ChatWindowHeader from "./ChatWindowHeader";
import ChatWindowBody from "./ChatWindowBody";
import MessageInput from "./MessageInput";
import { useEffect } from "react";
import ChatWindowSkeleton from "../skeleton/ChatWindowSkeleton";

const ChatWindowLayout = () => {
  const {
    activeConversationId,
    conversations,
    messages,
    messageLoading: loading,
    markAsSeen,
  } = useChatStore();
  const userId = useAuthStore((state) => state.user?._id);

  const selectedConvo =
    conversations.find((c) => c._id === activeConversationId) ?? null;
  const lastMessage = activeConversationId && messages[activeConversationId]?.items.at(-1);
  const unreadCount = userId ? selectedConvo?.unreadCounts?.[userId] ?? 0 : 0;
  const alreadySeen = selectedConvo?.seenBy?.some(
    (reader) => (typeof reader === "string" ? reader : reader._id) === userId,
  );
  const visibleMessageId =
    !loading && userId && lastMessage && lastMessage._id === selectedConvo?.lastMessage?._id &&
    (unreadCount > 0 || (!lastMessage.isOwn && !alreadySeen))
      ? lastMessage._id
      : undefined;

  useEffect(() => {
    if (activeConversationId && visibleMessageId) {
      void markAsSeen(activeConversationId, visibleMessageId);
    }
  }, [activeConversationId, markAsSeen, visibleMessageId]);

  if (!selectedConvo) {
    return <ChatWelcomeScreen />;
  }

  if (loading) {
    return <ChatWindowSkeleton />;
  }

  return (
    <SidebarInset className="flex flex-col h-full flex-1 overflow-hidden rounded-sm shadow-md">
      {/* Header */}
      <ChatWindowHeader chat={selectedConvo} />

      {/* Body */}
      <div className="flex-1 overflow-y-auto bg-primary-foreground">
        <ChatWindowBody />
      </div>

      {/* Footer */}
      <MessageInput key={selectedConvo._id} selectedConvo={selectedConvo} />
    </SidebarInset>
  );
};

export default ChatWindowLayout;
