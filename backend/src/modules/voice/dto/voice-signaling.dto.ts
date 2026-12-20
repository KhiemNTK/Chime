import { z } from 'zod';

const callId = z.uuid();
export const callKey = z.object({ callId });
export const startSchema = callKey.extend({ conversationId: z.string().regex(/^[a-f\d]{24}$/i) });
export const signalSchema = callKey.extend({
  signal: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('description'),
      description: z.object({
        type: z.enum(['offer', 'answer']),
        sdp: z.string().min(1).max(32_768),
      }),
    }),
    z.object({
      kind: z.literal('candidate'),
      candidate: z.object({
        candidate: z.string().min(1).max(2048),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(32).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      }),
    }),
  ]),
});

export type CallSignal = z.output<typeof signalSchema>['signal'];
