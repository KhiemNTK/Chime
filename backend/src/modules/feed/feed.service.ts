import { assertAllowed, ownedSubject } from '#app/modules/authorization/ability';
import type { FeedSubmission } from '#app/modules/feed/dto/feed.dto';
import type { Model, FilterQuery, ClientSession, Types } from 'mongoose';
import type { EntityId, PublicUser } from '#app/types/database';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import Friend from '#app/modules/friends/friend.model';
import Post from '#app/modules/feed/post.model';
import PostComment from '#app/modules/feed/post-comment.model';
import { HttpError } from '#app/shared/http-error';
import { getSortedIds } from '#app/shared/identifiers';

type FeedEntry = {
  _id: Types.ObjectId;
  authorId: Types.ObjectId | PublicUser;
  content?: string | null;
  createdAt: Date;
  deletedAt?: Date | null;
};

const pageSize = 20;
const author = {
  path: 'authorId',
  select: 'displayName username avatarUrl',
  options: { lean: true },
  transform: (user: PublicUser | null, id: EntityId) => user ?? { _id: id },
};
const relatedUsers = async (userId: EntityId, status: 'accepted' | 'blocked') => {
  const relationships = await Friend.find({ status, $or: [{ userA: userId }, { userB: userId }] })
    .select('userA userB')
    .lean();
  return relationships.map(({ userA, userB }) => (userA.equals(userId) ? userB : userA));
};

export const requireVisiblePost = async (
  postId: EntityId,
  userId: EntityId,
  session: ClientSession | null = null,
) => {
  const post = await Post.findOne({ _id: postId, deletedAt: null }).session(session).lean();
  if (post) {
    if (post.authorId.equals(userId)) {
      assertAllowed(
        { id: userId },
        'read',
        ownedSubject('Post', { authorId: String(post.authorId) }),
      );
      return post;
    }
    const [userA, userB] = getSortedIds(String(userId), String(post.authorId));
    const friendship = await Friend.exists({ userA, userB, status: 'accepted' }).session(session);
    assertAllowed(
      { id: userId },
      'read',
      ownedSubject('Post', {
        authorId: String(post.authorId),
        friendIds: friendship ? [String(userId)] : [],
        deleted: false,
      }),
      'Post not available',
      404,
    );
    return post;
  }
  throw new HttpError(404, 'Post not available');
};

const populateAuthors = async <T>(model: Model<T>, items: FeedEntry[]) => {
  await model.populate(items, author);
  return items.map(({ _id, content, authorId, createdAt }) => ({
    _id,
    content,
    author: authorId,
    createdAt,
  }));
};

const page = async <T>(model: Model<T>, filter: FilterQuery<T>, cursor?: string) => {
  const items = await model
    .find({ ...filter, ...(cursor && { _id: { $lt: cursor } }) })
    .sort({ _id: -1 })
    .limit(pageSize + 1)
    .lean<FeedEntry[]>();
  const hasMore = items.length > pageSize;
  if (hasMore) items.pop();
  return {
    items: await populateAuthors(model, items),
    nextCursor: hasMore ? (items.at(-1)?._id ?? null) : null,
  };
};

const createOnce = async <T>(model: Model<T>, key: FilterQuery<T>, content: string) => {
  let data;
  let created = true;
  try {
    data = (await model.create({ ...key, content })).toObject<FeedEntry>();
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    data = await model.findOne(key).lean<FeedEntry>();
    if (!data || data.deletedAt) throw new HttpError(404, 'Post not available');
    if (data.content !== content) throw new HttpError(409, 'This submission ID was already used');
    created = false;
  }
  return { item: (await populateAuthors(model, [data]))[0], created };
};

export const listFeed = async (userId: EntityId, cursor?: string) => {
  const friends = await relatedUsers(userId, 'accepted');
  return page(Post, { authorId: { $in: [userId, ...friends] }, deletedAt: null }, cursor);
};

export const getPost = async (postId: EntityId, userId: EntityId) =>
  (await populateAuthors(Post, [await requireVisiblePost(postId, userId)]))[0];

export const createPost = (authorId: EntityId, { clientRequestId, content }: FeedSubmission) =>
  createOnce(Post, { authorId, clientRequestId }, content);

export const deletePost = async (postId: EntityId, authorId: EntityId) => {
  const post = await Post.findOne({ _id: postId, authorId }).select('authorId').lean();
  if (!post) throw new HttpError(404, 'Post not available');
  assertAllowed(
    { id: authorId },
    'delete',
    ownedSubject('Post', { authorId: String(post.authorId) }),
    'Post not available',
    404,
  );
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

export const listPostComments = async (postId: EntityId, userId: EntityId, cursor?: string) => {
  await requireVisiblePost(postId, userId);
  const blocked = await relatedUsers(userId, 'blocked');
  return page(
    PostComment,
    { postId, ...(blocked.length && { authorId: { $nin: blocked } }) },
    cursor,
  );
};

export const createPostComment = async (
  postId: EntityId,
  authorId: EntityId,
  { clientRequestId, content }: FeedSubmission,
) => {
  await requireVisiblePost(postId, authorId);
  return createOnce(PostComment, { postId, authorId, clientRequestId }, content);
};
