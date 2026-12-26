import { assertAllowed } from '#app/modules/authorization/ability';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import { Router } from 'express';
import { reviewQueue, reviewReport } from '#app/modules/moderation/moderation.controller';

const router = Router();
router.use((req, res, next) => {
  const actor = authenticatedUser(req);
  assertAllowed(
    { id: actor._id, role: actor.role },
    'reviewReports',
    'Report',
    'Moderator access required',
  );
  next();
});
router.get('/reports', reviewQueue);
router.patch('/reports/:reportId', reviewReport);

export default router;
