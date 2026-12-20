import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { objectIdSchema } from '#app/validations/conversation.validation';
import { clientMessageIdSchema } from '#app/validations/attachment.validation';
import {
  createPost,
  createPostComment,
  deletePost,
  getPost,
  listFeed,
  listPostComments,
} from '#app/services/feed.service';

const router = Router();
const limitWrites = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many submissions. Try again later.' },
});
const pageQuery = z.object({ cursor: objectIdSchema.optional() });
const submission = (max) =>
  z.object({
    content: z.string().trim().min(1).max(max),
    clientRequestId: clientMessageIdSchema,
  });
const postSchema = submission(2000);
const commentSchema = submission(1000);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/', async (req, res) => {
  const { cursor } = pageQuery.parse(req.query);
  return res.json(await listFeed(req.user._id, cursor));
});
router.post('/', limitWrites, async (req, res) => {
  const { item, created } = await createPost(req.user._id, postSchema.parse(req.body));
  return res.status(created ? 201 : 200).json({ post: item });
});
router.get('/:postId', async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  return res.json({ post: await getPost(id, req.user._id) });
});
router.delete('/:postId', async (req, res) => {
  await deletePost(objectIdSchema.parse(req.params.postId), req.user._id);
  return res.sendStatus(204);
});
router.get('/:postId/comments', async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  const { cursor } = pageQuery.parse(req.query);
  return res.json(await listPostComments(id, req.user._id, cursor));
});
router.post('/:postId/comments', limitWrites, async (req, res) => {
  const id = objectIdSchema.parse(req.params.postId);
  const { item, created } = await createPostComment(
    id,
    req.user._id,
    commentSchema.parse(req.body),
  );
  return res.status(created ? 201 : 200).json({ comment: item });
});

export default router;
