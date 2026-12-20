import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { isPushEndpoint } from '#app/libs/webPush';
import {
  getPushStatus,
  subscribePush,
  unsubscribePush,
} from '#app/services/pushSubscription.service';

const router = Router();
const limitSubscriptions = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
const subscriptionSchema = z.object({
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

router.get('/device', async (req, res) => {
  const status = await getPushStatus(req.user._id, req.cookies?.refreshToken);
  return res.set('Cache-Control', 'no-store').json(status);
});

router.put('/device', limitSubscriptions, async (req, res) => {
  await subscribePush(req.user._id, req.cookies?.refreshToken, subscriptionSchema.parse(req.body));
  return res.sendStatus(204);
});

router.delete('/device', async (req, res) => {
  await unsubscribePush(req.user._id, req.cookies?.refreshToken);
  return res.sendStatus(204);
});

export default router;
