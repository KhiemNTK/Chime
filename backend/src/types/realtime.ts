import type { Server, Socket } from 'socket.io';
import type { buildNewMessageEvent } from '#app/modules/messages/message-presentation';
import type { CallEndReason } from '#app/modules/voice/voice-call.model';
import type { CallHistoryChanged } from '#app/modules/voice/dto/call-history.dto';
import type { CallSignal } from '#app/modules/voice/dto/voice-signaling.dto';
import type { MessageReceiptsChanged } from '#app/modules/messages/dto/message-receipt.dto';

export type VoiceAction =
  | 'start'
  | 'accept'
  | 'decline'
  | 'end'
  | 'heartbeat'
  | 'connected'
  | 'signal';
type ClientEvents = Record<`voice:${VoiceAction}`, (value: unknown, acknowledge?: unknown) => void>;
type CallKey = { callId: string };
type GroupChange = { conversationId: string; revision: number; groupId?: string };
type MessageEvent = ReturnType<typeof buildNewMessageEvent>;

export interface ServerEvents {
  'message-receipts': (event: MessageReceiptsChanged) => void;
  'chat-ready': () => void;
  'online-users': (users: string[]) => void;
  'presence-changed': (presence: { userId: string; online: boolean }) => void;
  'friends-changed': () => void;
  'conversation-created': (event: { conversationId: string }) => void;
  'group-updated': (event: GroupChange) => void;
  'group-access-revoked': (event: GroupChange) => void;
  'channels-changed': (event: { groupId: string }) => void;
  'read-message': (event: {
    conversationId: string;
    lastMessageId: string;
    channelGroupId?: string;
    messageSequence?: number;
    seenBy: string[];
    unreadCounts: Record<string, number>;
  }) => void;
  'new-message': (message: MessageEvent) => void;
  'scheduled-messages-changed': (event: { conversationId: string }) => void;
  'message-updated': (message: MessageEvent) => void;
  'voice:incoming': (event: CallKey & { callerName: string; ringMs: number }) => void;
  'voice:accepted': (event: CallKey) => void;
  'voice:claimed': (event: CallKey) => void;
  'voice:signal': (event: CallKey & { signal: CallSignal }) => void;
  'voice:ended': (event: CallKey & { reason: CallEndReason }) => void;
  'voice:history': (event: CallHistoryChanged) => void;
}

export interface InterServerEvents {
  'chime:presence': (ack: (users: string[]) => void) => void;
  'chime:voice-online': (userId: string, ack: (online: boolean) => void) => void;
  'chime:transport-ready': (token: string) => void;
}

type SocketData = { userId: string; sessionId: string; displayName: string };
export type ChimeServer = Server<ClientEvents, ServerEvents, InterServerEvents, SocketData>;
export type ChimeSocket = Socket<ClientEvents, ServerEvents, InterServerEvents, SocketData>;
