import { subscriptionSchema } from '#app/modules/notifications/dto/notification.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  getPushStatus,
  subscribePush,
  unsubscribePush,
} from '#app/modules/notifications/push-subscription.service';

const router = Router();
const limitSubscriptions = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
router.get('/device', async (req, res) => {
  const status = await getPushStatus(authenticatedUser(req)._id, req.cookies?.refreshToken);
  return res.set('Cache-Control', 'no-store').json(status);
});

router.put('/device', limitSubscriptions, async (req, res) => {
  await subscribePush(
    authenticatedUser(req)._id,
    req.cookies?.refreshToken,
    subscriptionSchema.parse(req.body),
  );
  return res.sendStatus(204);
});

router.delete('/device', async (req, res) => {
  await unsubscribePush(authenticatedUser(req)._id, req.cookies?.refreshToken);
  return res.sendStatus(204);
});

export default router;
