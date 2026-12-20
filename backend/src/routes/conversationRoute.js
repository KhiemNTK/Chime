import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { downloadAttachment, startAttachmentUpload } from '#app/controllers/attachmentController';
import {
  createConversation,
  getConversation,
  getConversations,
  getMessageContext,
  getMessages,
  markAsSeen,
  manageGroup,
  searchMessages,
  validateCreateConversation,
} from '#app/controllers/conversationController';
import { checkGroupFriendship } from '#app/middlewares/friendMiddleware';
import { deleteMessage, editMessage } from '#app/controllers/messageController';
import { getConversationMute, setConversationMute } from '#app/services/pushSubscription.service';
import { objectIdSchema } from '#app/validations/conversation.validation';
import { submitReport } from '#app/controllers/moderationController';
import { listVoiceCalls, seeMissedCalls } from '#app/services/voiceCallHistory.service';

const router = Router();
const limitReports = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many reports. Try again later.' },
});
const limitUploads = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many upload attempts. Try again later.' },
});

router.post('/', validateCreateConversation, checkGroupFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId', getConversation);
router.get('/:conversationId/calls', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const cursor = z.string().min(1).max(128).optional().parse(req.query.cursor);
  return res
    .set('Cache-Control', 'no-store')
    .json(await listVoiceCalls(conversationId, req.user._id, cursor));
});
router.patch('/:conversationId/calls/seen', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { throughId } = z.object({ throughId: objectIdSchema }).parse(req.body);
  await seeMissedCalls(conversationId, req.user._id, throughId);
  return res.sendStatus(204);
});
router.get('/:conversationId/messages', getMessages);
router.get('/:conversationId/messages/search', searchMessages);
router.get('/:conversationId/messages/:messageId/context', getMessageContext);
router.patch('/:conversationId/messages/:messageId', editMessage);
router.delete('/:conversationId/messages/:messageId', deleteMessage);
router.post('/:conversationId/messages/:messageId/reports', limitReports, submitReport);
router.post('/:conversationId/attachments', limitUploads, startAttachmentUpload);
router.get('/:conversationId/messages/:messageId/attachment', downloadAttachment);
router.patch('/:conversationId/seen', markAsSeen);
router.get('/:conversationId/notifications', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  return res
    .set('Cache-Control', 'no-store')
    .json(await getConversationMute(conversationId, req.user._id));
});
router.patch('/:conversationId/notifications', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { muted } = z.object({ muted: z.boolean() }).parse(req.body);
  return res.json(await setConversationMute(conversationId, req.user._id, muted));
});
router.patch('/:conversationId/group', manageGroup);

export default router;
