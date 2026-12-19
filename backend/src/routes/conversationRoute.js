import { Router } from 'express';
import {
  createConversation,
  getConversation,
  getConversations,
  getMessages,
  markAsSeen,
  validateCreateConversation,
} from '../controllers/conversationController.js';
import { checkGroupFriendship } from '../middlewares/friendMiddleware.js';

const router = Router();

router.post('/', validateCreateConversation, checkGroupFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId', getConversation);
router.get('/:conversationId/messages', getMessages);
router.patch('/:conversationId/seen', markAsSeen);

export default router;
