
import type { ChatState } from "@/types/store";
import type { Conversation, Message } from "@/types/chat";
import type { User } from "@/types/user";

/**
 * Deduplicate direct conversations that share the same participant pair.
 * Keeps the one with the most recent `lastMessageAt`.
 */
export const deduplicateDirectConversations = (
  conversations: Conversation[]
): Conversation[] => {
  const seen = new Map<string, Conversation>();

  for (const convo of conversations) {
    if (convo.type !== "direct") continue;

    const key = [...convo.participants.map((p) => p._id)].sort().join("-");
    const existing = seen.get(key);

    if (!existing ||
        (convo.isPrimaryDirect && !existing.isPrimaryDirect) ||
        (!!convo.isPrimaryDirect === !!existing.isPrimaryDirect && compareConversations(convo, existing) < 0)) {
      seen.set(key, convo);
    }
  }

  const directIds = new Set(seen.values());
  return conversations.filter(
    (c) => c.type !== "direct" || directIds.has(c)
  );
};

export const compareConversations = (a: Conversation, b: Conversation) =>
  (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "") || b._id.localeCompare(a._id);

export const compareMessages = (a: Message, b: Message) =>
  (a.sequence ?? 0) - (b.sequence ?? 0) || a._id.localeCompare(b._id);

export const getMessageSyncAnchor = (page?: ChatState["messages"][string]) => {
  if (!page || page.nextCursor === undefined) return undefined;
  let previous: Message | undefined;
  for (const message of page.items) {
    if (previous && message.sequence && message.sequence > (previous.sequence ?? 0) + 1) break;
    previous = message;
  }
  return previous?._id;
};

/** Append a new message to the conversation's message list in state. */
export const appendMessage = (
  messagesState: ChatState["messages"],
  convoId: string,
  message: Message
): ChatState["messages"] => {
  const current = messagesState[convoId];
  const items = current?.items ?? [];
  
  if (items.some((m) => m._id === message._id)) {
    return messagesState;
  }

  const merged = [...items, message];
  const last = items.at(-1);
  if (last && compareMessages(last, message) > 0) merged.sort(compareMessages);

  return {
    ...messagesState,
    [convoId]: {
      ...current,
      items: merged,
      hasMore: current?.hasMore ?? false,
      nextCursor: current?.nextCursor,
    },
  };
};

export const clearConfirmedMessages = (
  outgoing: ChatState["outgoingMessages"],
  confirmed: Message[],
): ChatState["outgoingMessages"] => {
  let remaining = outgoing;
  for (const message of confirmed) {
    const id = message.clientMessageId;
    const pending = id && remaining[id];
    if (!id || !pending || pending.senderId !== message.senderId ||
        pending.conversationId !== message.conversationId) continue;
    if (remaining === outgoing) remaining = { ...outgoing };
    delete remaining[id];
  }
  return remaining;
};

/** Build a lastMessage patch for a conversation after sending. */
export const buildLastMessagePatch = (
  savedMessage: Message,
  userId: string,
  displayName: string,
  avatarUrl?: string
): Pick<Conversation, "lastMessage" | "lastMessageAt" | "messageSequence" | "seenBy"> => ({
  lastMessage: {
    _id: savedMessage._id,
    content: savedMessage.content || savedMessage.attachment?.name || "",
    createdAt: savedMessage.createdAt,
    sender: { _id: userId, displayName, avatarUrl },
  },
  lastMessageAt: savedMessage.createdAt,
  messageSequence: savedMessage.sequence,
  seenBy: [userId],
});

export const filterValidConversations = <T extends  Conversation>(c: T) =>
  c.type !== "group" || (c.participants?.length ?? 0) > 0;

export const updateMessageState = (state: ChatState, savedMessage: Message, convoId: string, user: User): Partial<ChatState> => {
  const messageWithOwn: Message = { ...savedMessage, isOwn: true };
  const lastMessagePatch = buildLastMessagePatch(
    savedMessage,
    user._id,
    user.displayName ?? "",
    user.avatarUrl
  );

  return {
    messages: appendMessage(state.messages, convoId, messageWithOwn),
    outgoingMessages: clearConfirmedMessages(state.outgoingMessages, [savedMessage]),
    conversations: state.conversations.map((conversation) => {
      if (conversation._id !== convoId || conversation.lastMessage?._id === savedMessage._id ||
          (conversation.messageSequence ?? 0) > (savedMessage.sequence ?? 0) ||
          (conversation.lastMessageAt ?? "") > savedMessage.createdAt) {
        return conversation;
      }
      return { ...conversation, ...lastMessagePatch };
    }).sort(compareConversations),
  };
};
