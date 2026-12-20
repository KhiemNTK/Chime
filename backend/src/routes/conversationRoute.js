import { Router } from 'express';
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
} from '../controllers/conversationController.js';
import { checkGroupFriendship } from '../middlewares/friendMiddleware.js';

const router = Router();

router.post('/', validateCreateConversation, checkGroupFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId', getConversation);
router.get('/:conversationId/messages', getMessages);
router.get('/:conversationId/messages/search', searchMessages);
router.get('/:conversationId/messages/:messageId/context', getMessageContext);
router.patch('/:conversationId/seen', markAsSeen);
router.patch('/:conversationId/group', manageGroup);

export default router;
