import { useChatStore } from "@/stores/useChatStore";
import type { Conversation, MessageContext } from "@/types/chat";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useAuthStore } from "@/stores/useAuthStore";
import { Separator } from "@/components/ui/separator";
import UserAvatar from "./UserAvatar";
import StatusBadge from "./StatusBadge";
import GroupChatAvatar from "./GroupChatAvatar";
import GroupSettingsDialog from "./GroupSettingsDialog";
import MessageSearchDialog from "./MessageSearchDialog";
import ConversationNotifications from "./ConversationNotifications";
import { useSocketStore } from "@/stores/useSocketStore";
import { useVoiceCallStore } from "@/stores/useVoiceCallStore";
import { Button } from "@/components/ui/button";
import { Phone } from "lucide-react";
import CallHistoryDialog from "./CallHistoryDialog";

const ChatWindowHeader = ({ chat: selectedChat, onShowContext }: {
    chat?: Conversation;
    onShowContext?: (context: MessageContext, target?: Conversation) => void;
}) => {
    const chat = useChatStore((state) => selectedChat ?? state.conversations.find(
        (conversation) => conversation._id === state.activeConversationId,
    ));
    const userId = useAuthStore((state) => state.user?._id);
    const otherUser = chat?.type === "direct" ? chat.participants.find((p) => p._id !== userId) : undefined;
    const isOnline = useSocketStore((state) => !!otherUser && state.onlineUsers.has(otherUser._id));
    const startCall = useVoiceCallStore((state) => state.start);
    const inCall = useVoiceCallStore((state) => !!state.call);
    const syncStatus = useChatStore((state) => state.syncStatus);

    if (!chat) {
        return (
            <header className="md:hidden sticky top-0 z-10 flex items-center gap-2 px-4 py-2 w-full">
                <SidebarTrigger className="-ml-1 text-foreground" />
            </header>
        );
    }

    if (chat.type === "direct" && (!userId || !otherUser)) return;

    return (
        <header className="sticky top-0 z-10 px-4 py-2 flex items-center bg-background">
            <div className="flex items-center gap-2 w-full">
                <SidebarTrigger className="-ml-1 text-foreground" />
                <Separator
                    orientation="vertical"
                    className="mr-2 data-[orientation=vertical]:h-4"
                />

                <div className="p-2 min-w-0 flex-1 flex items-center gap-3">
                    {/* avatar */}
                    <div className="relative">
                        {chat.type === "direct" ? (
                            <>
                                <UserAvatar
                                    type={"sidebar"}
                                    name={otherUser?.displayName || "Chime"}
                                    avatarUrl={otherUser?.avatarUrl || undefined}
                                />
                                <StatusBadge
                                    status={
                                        isOnline ? "online" : "offline"
                                    }
                                />
                            </>
                        ) : (
                            <GroupChatAvatar
                                participants={chat.participants}
                                type="sidebar"
                            />
                        )}
                    </div>

                    {/* name */}
                    <h2 className="min-w-0 truncate font-semibold text-foreground">
                        {chat.type === "direct" ? otherUser?.displayName : chat.channel ? `#${chat.group?.name}` : chat.group?.name}
                    </h2>
                </div>
                {otherUser && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Start voice call"
                        title="Start voice call"
                        disabled={inCall}
                        onClick={() => void startCall(chat._id, otherUser.displayName)}
                    >
                        <Phone aria-hidden="true" />
                    </Button>
                )}
                {syncStatus === "syncing" && <span role="status" className="text-xs text-muted-foreground">Syncing…</span>}
                {syncStatus === "error" && <Button variant="ghost" size="sm" onClick={() => void useChatStore.getState().syncAfterConnect()}>Retry sync</Button>}
                {otherUser && <CallHistoryDialog key={chat._id} conversationId={chat._id} peerName={otherUser.displayName} />}
                {onShowContext && <MessageSearchDialog key={chat._id} conversation={chat} onSelect={onShowContext} />}
                <ConversationNotifications key={`notifications-${chat._id}`} conversationId={chat._id} />
                {chat.type === "group" && !chat.channel && <GroupSettingsDialog key={chat._id} conversation={chat} />}
            </div>
        </header>
    );
};

export default ChatWindowHeader;
