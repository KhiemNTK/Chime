import { Router } from 'express';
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

const router = Router();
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
router.get('/:conversationId/messages', getMessages);
router.get('/:conversationId/messages/search', searchMessages);
router.get('/:conversationId/messages/:messageId/context', getMessageContext);
router.patch('/:conversationId/messages/:messageId', editMessage);
router.delete('/:conversationId/messages/:messageId', deleteMessage);
router.post('/:conversationId/attachments', limitUploads, startAttachmentUpload);
router.get('/:conversationId/messages/:messageId/attachment', downloadAttachment);
router.patch('/:conversationId/seen', markAsSeen);
router.patch('/:conversationId/group', manageGroup);

export default router;
