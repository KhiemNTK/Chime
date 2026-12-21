import express from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  getSessions,
  refreshToken,
  revokeSession,
  signIn,
  signOut,
  signUp,
} from '#app/modules/auth/auth.controller';
import { protectedRoute } from '#app/modules/auth/auth.middleware';

const router = express.Router();

const limitAuthRequests = (limit: number, windowMs: number) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Too many requests. Try again later.' },
  });

const minute = 60 * 1000;
router.post('/signup', limitAuthRequests(5, 60 * minute), signUp);

router.post('/signin', limitAuthRequests(15, 15 * minute), signIn);

router.post('/signout', signOut);

router.post('/refresh', limitAuthRequests(60, 15 * minute), refreshToken);
router.get('/sessions', protectedRoute, getSessions);
router.delete('/sessions/:sessionId', protectedRoute, revokeSession);

export default router;
