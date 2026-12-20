import Friend from '#app/models/Friend';
import Post from '#app/models/Post';
import PostComment from '#app/models/PostComment';
import { HttpError } from '#app/services/auth.service';
import { getSortedIds } from '#app/utils/messageHelper';

const pageSize = 20;
const author = {
  path: 'authorId',
  select: 'displayName username avatarUrl',
  options: { lean: true },
  transform: (user, id) => user ?? { _id: id },
};
const relatedUsers = async (userId, status) => {
  const relationships = await Friend.find({ status, $or: [{ userA: userId }, { userB: userId }] })
    .select('userA userB')
    .lean();
  return relationships.map(({ userA, userB }) => (userA.equals(userId) ? userB : userA));
};

export const requireVisiblePost = async (postId, userId, session = null) => {
  const post = await Post.findOne({ _id: postId, deletedAt: null }).session(session).lean();
  if (post) {
    if (post.authorId.equals(userId)) return post;
    const [userA, userB] = getSortedIds(String(userId), String(post.authorId));
    if (await Friend.exists({ userA, userB, status: 'accepted' }).session(session)) return post;
  }
  throw new HttpError(404, 'Post not available');
};

const populateAuthors = async (model, items) => {
  await model.populate(items, author);
  return items.map(({ _id, content, authorId, createdAt }) => ({
    _id,
    content,
    author: authorId,
    createdAt,
  }));
};

const page = async (model, filter, cursor) => {
  const items = await model
    .find({ ...filter, ...(cursor && { _id: { $lt: cursor } }) })
    .sort({ _id: -1 })
    .limit(pageSize + 1)
    .lean();
  const hasMore = items.length > pageSize;
  if (hasMore) items.pop();
  return {
    items: await populateAuthors(model, items),
    nextCursor: hasMore ? items.at(-1)._id : null,
  };
};

const createOnce = async (model, key, content) => {
  let data;
  let created = true;
  try {
    data = (await model.create({ ...key, content })).toObject();
  } catch (error) {
    if (error.code !== 11000) throw error;
    data = await model.findOne(key).lean();
    if (!data || data.deletedAt) throw new HttpError(404, 'Post not available');
    if (data.content !== content) throw new HttpError(409, 'This submission ID was already used');
    created = false;
  }
  return { item: (await populateAuthors(model, [data]))[0], created };
};

export const listFeed = async (userId, cursor) => {
  const friends = await relatedUsers(userId, 'accepted');
  return page(Post, { authorId: { $in: [userId, ...friends] }, deletedAt: null }, cursor);
};

export const getPost = async (postId, userId) =>
  (await populateAuthors(Post, [await requireVisiblePost(postId, userId)]))[0];

export const createPost = (authorId, { clientRequestId, content }) =>
  createOnce(Post, { authorId, clientRequestId }, content);

export const deletePost = async (postId, authorId) => {
  const result = await Post.updateOne(
    { _id: postId, authorId, deletedAt: null },
    {
      $set: { deletedAt: new Date() },
      $unset: { content: 1 },
    },
  );
  if (
    !result.matchedCount &&
    !(await Post.exists({ _id: postId, authorId, deletedAt: { $ne: null } }))
  ) {
    throw new HttpError(404, 'Post not available');
  }
};

export const listPostComments = async (postId, userId, cursor) => {
  await requireVisiblePost(postId, userId);
  const blocked = await relatedUsers(userId, 'blocked');
  return page(
    PostComment,
    { postId, ...(blocked.length && { authorId: { $nin: blocked } }) },
    cursor,
  );
};

export const createPostComment = async (postId, authorId, { clientRequestId, content }) => {
  await requireVisiblePost(postId, authorId);
  return createOnce(PostComment, { postId, authorId, clientRequestId }, content);
};
