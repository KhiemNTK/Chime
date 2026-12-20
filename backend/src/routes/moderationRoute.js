import { Router } from 'express';
import { reviewQueue, reviewReport } from '#app/controllers/moderationController';

const router = Router();
router.use((req, res, next) => {
  if (req.user.role !== 'moderator')
    return res.status(403).json({ message: 'Moderator access required' });
  next();
});
router.get('/reports', reviewQueue);
router.patch('/reports/:reportId', reviewReport);

export default router;
