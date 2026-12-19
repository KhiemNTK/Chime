import express from 'express';
import { authMe, searchUser } from '../controllers/userController.js';

const router = express.Router();

router.get('/me', authMe);
router.get('/search', searchUser);

export default router;
