import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import {
  createScheduledMessageSchema,
  listScheduledMessagesSchema,
  scheduledConversationParams,
  scheduledMessageParams,
} from '#app/modules/scheduled-messages/dto/scheduled-message.dto';
import { notifyScheduledMessagesChanged } from '#app/modules/scheduled-messages/scheduled-message.events';
import {
  cancelScheduledMessage,
  createScheduledMessage,
  listScheduledMessages,
} from '#app/modules/scheduled-messages/scheduled-message.service';

const router = Router({ mergeParams: true });
const limitScheduleChanges = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many schedule changes. Try again shortly.' },
});

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/', async (req, res) => {
  const { conversationId } = scheduledConversationParams.parse(req.params);
  const page = await listScheduledMessages(
    conversationId,
    authenticatedUser(req)._id,
    listScheduledMessagesSchema.parse(req.query),
  );
  res.json(page);
});
router.post('/', limitScheduleChanges, async (req, res) => {
  const { conversationId } = scheduledConversationParams.parse(req.params);
  const senderId = authenticatedUser(req)._id;
  const result = await createScheduledMessage(
    conversationId,
    senderId,
    createScheduledMessageSchema.parse(req.body),
  );
  if (result.created) notifyScheduledMessagesChanged(String(senderId), conversationId);
  res.status(result.created ? 201 : 200).json({ item: result.item });
});
router.delete('/:scheduleId', limitScheduleChanges, async (req, res) => {
  const { conversationId, scheduleId } = scheduledMessageParams.parse(req.params);
  const senderId = authenticatedUser(req)._id;
  if (await cancelScheduledMessage(conversationId, senderId, scheduleId))
    notifyScheduledMessagesChanged(String(senderId), conversationId);
  res.sendStatus(204);
});

export default router;
