import { ConversationPermissionsContext, useLoadConversationPermissions } from "@/hooks/useConversationPermissions";
import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import ChatWelcomeScreen from "./ChatWelcomeScreen";
import { SidebarInset } from "@/components/ui/sidebar";
import ChatWindowHeader from "./ChatWindowHeader";
import GroupChannels from "./GroupChannels";
import ChatWindowBody from "./ChatWindowBody";
import MessageInput from "./MessageInput";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isAxiosError } from "axios";
import ChatWindowSkeleton from "@/components/skeleton/ChatWindowSkeleton";
import MessageContextView from "./MessageContextView";
import { chatService } from "@/services/chatService";
import { useSocketStore } from "@/stores/useSocketStore";
import { applyMessageUpdates } from "@/lib/chat.utils";
import type { Conversation, Message, MessageContext } from "@/types/chat";

const ActiveChatWindow = ({ conversation, initialContext }: {
  conversation: Conversation;
  initialContext?: MessageContext;
}) => {
  const permissions = useLoadConversationPermissions(conversation._id, conversation.channel?.groupId);
  const messagePage = useChatStore((state) => state.messages[conversation._id]);
  const loading = useChatStore((state) => state.messageLoading);
  const markAsSeen = useChatStore((state) => state.markAsSeen);
  const userId = useAuthStore((state) => state.user?._id);
  const [context, setContext] = useState<MessageContext | null>(initialContext ?? null);
  const [reply, setReply] = useState<Message>();
  const socket = useSocketStore((state) => state.socket);
  const updates = useChatStore((state) => state.messageUpdates);
  const contextRequest = useRef<AbortController>(null);
  const contextId = context?.anchorId;
  const currentReply = reply && (messagePage?.items.find(({ _id }) => _id === reply._id) ?? reply);

  useEffect(() => {
    if (useChatStore.getState().initialMessageContext?.conversationId === conversation._id) {
      useChatStore.setState({ initialMessageContext: undefined });
    }
  }, [conversation._id]);

  const closeContext = () => {
    contextRequest.current?.abort();
    setContext(null);
  };
  const startReply = (message: Message) => {
    closeContext();
    setReply(message);
  };

  const openContext = useCallback(
    async (messageId: string) => {
      contextRequest.current?.abort();
      const request = new AbortController();
      contextRequest.current = request;
      try {
        const result = await chatService.fetchMessageContext(
          conversation._id,
          messageId,
          request.signal,
        );
        if (!request.signal.aborted) setContext(result);
      } catch (error) {
        if (!request.signal.aborted) {
          if (isAxiosError(error) && [403, 404].includes(error.response?.status ?? 0))
            setContext(null);
          toast.error("Couldn't open the original message.");
        }
      }
    },
    [conversation._id],
  );

  useEffect(() => () => contextRequest.current?.abort(), []);
  useEffect(() => {
    if (!socket || !contextId) return;
    const refresh = () => {
      void openContext(contextId);
    };
    socket.on("chat-ready", refresh);
    return () => {
      socket.off("chat-ready", refresh);
    };
  }, [contextId, openContext, socket]);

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
    <ConversationPermissionsContext.Provider value={permissions}>
    <SidebarInset className="flex flex-col h-full flex-1 overflow-hidden rounded-sm shadow-md">
      {/* Header */}
      <ChatWindowHeader
        chat={conversation}
        onShowContext={(result, target) => {
          contextRequest.current?.abort();
          if (target) useChatStore.getState().openConversation(target, result);
          else setContext(result);
        }}
      />
      {conversation.type === "group" && <GroupChannels conversation={conversation} />}

      {/* Body */}
      <div className="flex-1 overflow-y-auto bg-primary-foreground">
        {context ? (
          <MessageContextView
            conversation={conversation}
            context={context}
            onBack={closeContext}
            onReply={startReply}
            onOpenContext={openContext}
          />
        ) : (
          <ChatWindowBody onReply={startReply} onOpenContext={openContext} />
        )}
      </div>

      {/* Footer */}
      <div hidden={!!context}>
        <MessageInput
          selectedConvo={conversation}
          replyingTo={currentReply && applyMessageUpdates(currentReply, updates)}
          onClearReply={() => setReply(undefined)}
        />
      </div>
    </SidebarInset>
    </ConversationPermissionsContext.Provider>
  );
};

const ChatWindowLayout = () => {
  const conversation = useChatStore((state) =>
    state.conversations.find(({ _id }) => _id === state.activeConversationId),
  );
  const initialContext = useChatStore((state) => state.initialMessageContext);
  return conversation ? (
    <ActiveChatWindow
      key={conversation._id}
      conversation={conversation}
      initialContext={initialContext?.conversationId === conversation._id ? initialContext.context : undefined}
    />
  ) : (
    <ChatWelcomeScreen />
  );
};

export default ChatWindowLayout;
