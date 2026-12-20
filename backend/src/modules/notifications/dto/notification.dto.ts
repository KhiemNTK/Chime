import { z } from 'zod';
import { isPushEndpoint } from '#app/modules/notifications/web-push';

export const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .max(2048)
    .refine(isPushEndpoint, 'Unsupported push provider')
    .transform((value) => new URL(value).href),
  expirationTime: z.number().int().min(0).max(8.64e15).nullish(),
  keys: z.object({
    p256dh: z
      .string()
      .regex(/^[A-Za-z0-9_-]{87}$/, 'Invalid push public key')
      .refine((value) => Buffer.from(value, 'base64url')[0] === 4, 'Invalid push public key'),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/, 'Invalid push authentication secret'),
  }),
});

export const conversationMuteSchema = z.object({ muted: z.boolean() });
export type PushSubscriptionInput = z.output<typeof subscriptionSchema>;
