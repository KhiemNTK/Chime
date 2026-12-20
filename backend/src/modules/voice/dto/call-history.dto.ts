import { z } from 'zod';
import type { CallOutcome } from '#app/modules/voice/voice-call.model';
import { objectIdSchema } from '#app/shared/identifiers';

export const callHistoryCursorParam = z.string().min(1).max(128).optional();
export const callHistoryCursorSchema = z.tuple([z.iso.datetime(), objectIdSchema]);
export const seeMissedCallsSchema = z.object({ throughId: objectIdSchema });

export type CallHistoryEntry = {
  id: string;
  direction: 'incoming' | 'outgoing';
  startedAt: string;
  endedAt?: string | null;
  connectedAt?: string | null;
  outcome?: CallOutcome | null;
  unread: boolean;
};

export type CallHistoryPage = {
  calls: CallHistoryEntry[];
  nextCursor: string | null;
};

export type CallHistoryChanged = {
  conversationId: string;
  id: string;
  outcome: CallOutcome;
  calleeId: string;
};
