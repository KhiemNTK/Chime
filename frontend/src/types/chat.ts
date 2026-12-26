export interface Participant {
  _id: string;
  displayName: string;
  username?: string;
  avatarUrl?: string | null;
  joinedAt: string;
}

export interface SeenUser {
  _id: string;
  displayName?: string;
  avatarUrl?: string | null;
}

export interface Group {
  name: string;
  createdBy: string;
  ownerId?: string;
  revision?: number;
}

export type GroupAction =
  | { action: "rename"; name: string }
  | { action: "add-members"; memberIds: string[] }
  | { action: "remove-member" | "transfer-owner"; memberId: string }
  | { action: "leave" };

export interface GroupChange {
  conversationId: string;
  revision: number;
  groupId?: string;
}

export type ChannelVisibility = "group" | "private";

export interface ChannelSummary {
  id: string;
  name: string;
  visibility: ChannelVisibility;
  unreadCount: number;
  messageSequence: number;
  memberIds?: string[];
}

export interface LastMessage {
  _id: string;
  revision?: number;
  content: string;
  createdAt: string;
  sender: {
    _id: string;
    displayName: string;
    avatarUrl?: string | null;
  };
}

export interface Conversation {
  _id: string;
  type: "direct" | "group";
  isPrimaryDirect?: boolean;
  group: Group;
  channel?: { groupId: string; visibility: ChannelVisibility };
  participants: Participant[];
  lastMessageAt: string | null;
  messageSequence?: number;
  seenBy: (SeenUser | string)[];
  lastMessage: LastMessage | null;
  unreadCounts: Record<string, number>; // key = userId, value = unread count
  createdAt: string;
  updatedAt: string;
}

export interface ConversationResponse {
  conversations: Conversation[];
  nextCursor: string | null;
}

export interface ReadReceipt {
  conversationId: string;
  lastMessageId: string;
  unreadCounts: Record<string, number>;
  seenBy: string[];
  channelGroupId?: string;
  messageSequence?: number;
}

export interface MessageAttachment {
  _id: string;
  name: string;
  contentType: string;
  size: number;
}

export interface MessageReply {
  _id: string;
  senderId: string;
  preview: string;
  deletedAt?: string;
  revision?: number;
}

export interface Message {
  receipts?: MessageReceiptSummary;
  _id: string;
  conversationId: string;
  senderId: string;
  sequence?: number;
  revision?: number;
  editedAt?: string;
  deletedAt?: string;
  replyTo?: MessageReply;
  sharedPostId?: string;
  sender?: { _id: string; displayName: string | null; avatarUrl?: string | null };
  clientMessageId?: string;
  content: string | null;
  attachment?: MessageAttachment;
  imgUrl?: string | null;
  updatedAt?: string | null;
  createdAt: string;
  isOwn?: boolean;
}

export interface MessageReceiptSummary {
  messageId: string;
  deliveredTo: string[];
  readBy: string[];
}
export interface MessageReceiptsChanged {
  conversationId: string;
  receipts: MessageReceiptSummary[];
}

export interface MessageSearchPage {
  messages: Message[];
  nextCursor: string | null;
}

export interface GroupMessageSearchFilters {
  q: string;
  senderId?: string;
  from?: string;
  until?: string;
  hasAttachment?: true;
}

export interface GroupMessageSearchHit {
  id: string;
  conversationId: string;
  channelName: string;
  isGeneral: boolean;
  senderName: string | null;
  createdAt: string;
  preview: string;
}

export interface GroupMessageSearchPage {
  items: GroupMessageSearchHit[];
  nextCursor: string | null;
  conversationIds: string[];
}

export interface MessageContext {
  anchorId: string;
  messages: Message[];
  olderCursor?: string | null;
  newerCursor?: string | null;
}

export type HistoryDirection = 'older' | 'newer' | 'latest';
export interface MessageWindow {
  items: Message[];
  nextCursor?: string | null;
  hasMore: boolean;
  newerCursor?: string | null;
  loading?: HistoryDirection;
  error?: HistoryDirection;
}

export interface ConversationSyncPage {
  mode: "snapshot" | "delta";
  cursor: string;
  hasMore: boolean;
  conversation: Conversation;
  messages: Message[];
  updates: Message[];
  receipts: MessageReceiptSummary[];
  nextHistoryCursor?: string | null;
  stateChanged: boolean;
}

export interface PendingMessage {
  clientMessageId: string;
  conversationId: string;
  type: Conversation["type"];
  senderId: string;
  content: string;
  replyToId?: string;
  sharedPostId?: string;
  file?: File;
  uploadProgress?: number;
  attachmentId?: string;
  status: "saving" | "queued" | "sending" | "failed";
  queuedAt?: number;
  error?: string;
}
