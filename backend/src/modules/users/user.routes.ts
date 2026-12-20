import express from 'express';
import { authMe, searchUser } from '#app/modules/users/user.controller';

const router = express.Router();

router.get('/me', authMe);
router.get('/search', searchUser);

export default router;
