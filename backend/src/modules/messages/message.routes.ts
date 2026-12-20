import express from 'express';
import { sendDirectMessage, sendGroupMessage } from '#app/modules/messages/message.controller';

const router = express.Router();

router.post('/direct', sendDirectMessage);
router.post('/group', sendGroupMessage);

export default router;
