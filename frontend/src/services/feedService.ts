import api from "@/lib/axios";

export interface FeedItem {
  _id: string;
  author: {
    _id: string;
    displayName?: string;
    username?: string;
    avatarUrl?: string | null;
  };
  content: string;
  createdAt: string;
}

export interface FeedPageResult {
  items: FeedItem[];
  nextCursor: string | null;
}

export const feedService = {
  async list(signal: AbortSignal, cursor?: string) {
    const { data } = await api.get<FeedPageResult>("/posts", {
      signal,
      params: { cursor },
    });
    return data;
  },
  async get(id: string, signal: AbortSignal) {
    const { data } = await api.get<{ post: FeedItem }>(`/posts/${id}`, {
      signal,
    });
    return data.post;
  },
  async create(content: string, clientRequestId: string) {
    const { data } = await api.post<{ post: FeedItem }>("/posts", {
      content,
      clientRequestId,
    });
    return data.post;
  },
  async remove(id: string) {
    await api.delete(`/posts/${id}`);
  },
  async comments(postId: string, signal: AbortSignal, cursor?: string) {
    const { data } = await api.get<FeedPageResult>(
      `/posts/${postId}/comments`,
      { signal, params: { cursor } },
    );
    return data;
  },
  async comment(postId: string, content: string, clientRequestId: string) {
    const { data } = await api.post<{ comment: FeedItem }>(
      `/posts/${postId}/comments`,
      { content, clientRequestId },
    );
    return data.comment;
  },
};
