import { NavUser } from "@/components/sidebar/nav-user";
import { Sun, Moon, Rss } from "lucide-react";
import { Link } from "react-router";
import { Switch } from "@/components/ui/switch";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
} from "@/components/ui/sidebar";
import CreateConversationDialog from "@/components/chat/CreateConversationDialog";
import GroupChatList from "@/components/chat/GroupChatList";
import AddFriendModal from "@/components/chat/AddFriendModal";
import DirectMessageList from "@/components/chat/DirectMessageList";
import { useThemeStore } from "@/stores/useThemeStore";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import ConversationSkeleton from "@/components/skeleton/ConversationSkeleton";
import { Button } from "@/components/ui/button";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { isDark, toggleTheme } = useThemeStore();
  const { user } = useAuthStore();
  const convoLoading = useChatStore((state) => state.convoLoading);
  const nextCursor = useChatStore((state) => state.nextConversationCursor);
  const pageLoading = useChatStore((state) => state.conversationPageLoading);
  const pageError = useChatStore((state) => state.conversationPageError);
  const loadMore = useChatStore((state) => state.loadMoreConversations);
  return (
    <Sidebar variant="inset" {...props}>
      {/*Header*/}
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              asChild
              className="bg-gradient-primary"
            >
              <a href="#">
                <div className="flex w-full items-center px-2 justify-between">
                  <h1 className="text-xl font-bold text-white">Chime</h1>
                  <div className="flex items-center gap-2">
                    <Sun className="size-4 text-white/80" />
                    <Switch
                      checked={isDark}
                      onCheckedChange={toggleTheme}
                      className="data-[state=checked]:bg-background/80"
                    />
                    <Moon className="size-4 text-white/80" />
                  </div>
                </div>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      {/*Content*/}
      <SidebarContent className="beautiful-scrollbar">
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild><Link to="/feed"><Rss /> <span>Friends feed</span></Link></SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        {/* New Chat */}
        <SidebarGroup>
          <SidebarGroupContent>
            <CreateConversationDialog type="direct" />
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Group Chat */}
        <SidebarGroup>
          <div className="flex items-center justify-between">
            <SidebarGroupLabel className="uppercase">
              Group Chat
            </SidebarGroupLabel>
            <CreateConversationDialog type="group" />
          </div>

          <SidebarGroupContent>
            {convoLoading ? <ConversationSkeleton /> : <GroupChatList />}
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Dirrect Message */}
        <SidebarGroup>
          <SidebarGroupLabel className="uppercase">Direct messages</SidebarGroupLabel>
          <AddFriendModal />

          <SidebarGroupContent>
            {convoLoading ? <ConversationSkeleton /> : <DirectMessageList />}
          </SidebarGroupContent>
        </SidebarGroup>
        {nextCursor && (
          <SidebarGroup>
            {pageError && <p role="status" className="mb-2 text-sm text-destructive">Couldn't load more conversations.</p>}
            <Button variant="outline" size="sm" disabled={pageLoading || convoLoading} onClick={() => void loadMore()}>
              {pageLoading ? "Loading…" : pageError ? "Retry" : "Load more conversations"}
            </Button>
          </SidebarGroup>
        )}
      </SidebarContent>
      {/*Footer*/}
      <SidebarFooter>{user && <NavUser user={user} />}</SidebarFooter>
    </Sidebar>
  );
}
