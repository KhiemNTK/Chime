import { objectIdSchema } from '#app/shared/identifiers';
import {
  feedPageQuerySchema,
  createPostSchema,
  createCommentSchema,
} from '#app/modules/feed/dto/feed.dto';
import { authenticatedUser } from '#app/modules/auth/auth.middleware';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  createPost,
  createPostComment,
  deletePost,
  getPost,
  listFeed,
  listPostComments,
} from '#app/modules/feed/feed.service';

const router = Router();
const limitWrites = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many submissions. Try again later.' },
});
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/', async (req, res) => {
  const { cursor } = feedPageQuerySchema.parse(req.query);
  return res.json(await listFeed(authenticatedUser(req)._id, cursor));
});
router.post('/', limitWrites, async (req, res) => {
  const { item, created } = await createPost(
    authenticatedUser(req)._id,
    createPostSchema.parse(req.body),
  );
  return res.status(created ? 201 : 200).json({ post: item });
});
router.get('/:postId', async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  return res.json({ post: await getPost(id, authenticatedUser(req)._id) });
});
router.delete('/:postId', async (req, res) => {
  await deletePost(objectIdSchema.parse(req.params.postId), authenticatedUser(req)._id);
  return res.sendStatus(204);
});
router.get('/:postId/comments', async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  const { cursor } = feedPageQuerySchema.parse(req.query);
  return res.json(await listPostComments(id, authenticatedUser(req)._id, cursor));
});
router.post('/:postId/comments', limitWrites, async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  const { item, created } = await createPostComment(
    id,
    authenticatedUser(req)._id,
    createCommentSchema.parse(req.body),
  );
  return res.status(created ? 201 : 200).json({ comment: item });
});

export default router;
