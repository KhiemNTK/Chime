import ChatWindowLayout from "@/components/chat/ChatWindowLayout";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useChatStore } from "@/stores/useChatStore";
import { chatService } from "@/services/chatService";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
export const ChatAppPage = () => {
  const fetchConversations = useChatStore((state) => state.fetchConversations);
  const openConversation = useChatStore((state) => state.openConversation);
  const [searchParams, setSearchParams] = useSearchParams();
  const conversationId = searchParams.get("conversation");

  useEffect(() => {
    void fetchConversations();
  }, [fetchConversations]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === "chime:open-conversation" && typeof data.conversationId === "string" && /^[a-f0-9]{24}$/.test(data.conversationId)) {
        setSearchParams({ conversation: data.conversationId }, { replace: true });
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [setSearchParams]);

  useEffect(() => {
    if (!conversationId || !/^[a-f0-9]{24}$/.test(conversationId)) return;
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
  }, [conversationId, openConversation, setSearchParams]);

  return (
    <SidebarProvider>
      <AppSidebar />

      <div className="flex h-screen w-full p-2">
        <ChatWindowLayout />
      </div>
    </SidebarProvider>
  );
};

export default ChatAppPage;
