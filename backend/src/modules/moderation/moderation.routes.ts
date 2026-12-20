import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import { Router } from 'express';
import { reviewQueue, reviewReport } from '#app/modules/moderation/moderation.controller';

const router = Router();
router.use((req, res, next) => {
  if (authenticatedUser(req).role !== 'moderator')
    return res.status(403).json({ message: 'Moderator access required' });
  next();
});
router.get('/reports', reviewQueue);
router.patch('/reports/:reportId', reviewReport);

export default router;
