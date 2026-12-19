import { Router } from 'express';
import {
  createConversation,
  getConversations,
  getMessages,
  markAsSeen,
  validateCreateConversation,
} from '../controllers/conversationController.js';
import { checkFriendship } from '../middlewares/friendMiddleware.js';

const router = Router();

router.post('/', validateCreateConversation, checkFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId/messages', getMessages);
router.patch('/:conversationId/seen', markAsSeen);

export default router;
