import { Router } from 'express';
import {
  createConversation,
  getConversation,
  getConversations,
  getMessages,
  markAsSeen,
  manageGroup,
  validateCreateConversation,
} from '../controllers/conversationController.js';
import { checkGroupFriendship } from '../middlewares/friendMiddleware.js';

const router = Router();

router.post('/', validateCreateConversation, checkGroupFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId', getConversation);
router.get('/:conversationId/messages', getMessages);
router.patch('/:conversationId/seen', markAsSeen);
router.patch('/:conversationId/group', manageGroup);

export default router;
