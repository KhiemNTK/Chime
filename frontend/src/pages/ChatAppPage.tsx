import ChatWindowLayout from "@/components/chat/ChatWindowLayout";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useChatStore } from "@/stores/useChatStore";
import { useAuthStore } from "@/stores/useAuthStore";
import { chatService } from "@/services/chatService";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
export const ChatAppPage = () => {
  const fetchConversations = useChatStore((state) => state.fetchConversations);
  const openConversation = useChatStore((state) => state.openConversation);
  const accessToken = useAuthStore((state) => state.accessToken);
  const offlineSession = useAuthStore((state) => state.offlineSession);
  const [searchParams, setSearchParams] = useSearchParams();
  const conversationId = searchParams.get("conversation");

  useEffect(() => {
    if (accessToken) void fetchConversations();
  }, [accessToken, fetchConversations]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === "chime:open-conversation" && typeof data.conversationId === "string" && /^[a-f0-9]{24}$/.test(data.conversationId)) {
        setSearchParams({
          conversation: data.conversationId,
          ...(data.missedCall === true ? { calls: data.conversationId } : {}),
        }, { replace: true });
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [setSearchParams]);

  useEffect(() => {
    if (!conversationId || !/^[a-f0-9]{24}$/.test(conversationId)) return;
    if (!accessToken) {
      const cached = useChatStore.getState().conversations.find(({ _id }) => _id === conversationId);
      if (cached) openConversation(cached);
      return;
    }
    let active = true;
    void chatService.fetchConversation(conversationId).then((conversation) => {
      if (active) openConversation(conversation);
    }).catch(() => {
      if (active) toast.error("This conversation is unavailable.");
    }).finally(() => {
      if (active) setSearchParams((params) => {
        const next = new URLSearchParams(params);
        next.delete("conversation");
        return next;
      }, { replace: true });
    });
    return () => { active = false; };
  }, [accessToken, conversationId, openConversation, setSearchParams]);

  return (
    <SidebarProvider>
      <AppSidebar />

      <div className="flex h-screen min-w-0 w-full flex-col p-2">
        {offlineSession && (
          <p role="status" className="mb-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            Offline. New text messages will be sent when Chime reconnects.
          </p>
        )}
        <div className="flex min-h-0 flex-1">
          <ChatWindowLayout />
        </div>
      </div>
    </SidebarProvider>
  );
};

export default ChatAppPage;
