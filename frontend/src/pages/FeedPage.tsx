import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { isAxiosError } from "axios";
import { Link, useNavigate, useParams } from "react-router";
import { Button } from "@/components/ui/button";
import FeedComposer from "@/components/feed/FeedComposer";
import { FeedByline, PostCard } from "@/components/feed/PostCard";
import {
  feedService,
  type FeedItem,
  type FeedPageResult,
} from "@/services/feedService";

type FetchPage = (
  signal: AbortSignal,
  cursor?: string,
) => Promise<FeedPageResult>;

function useFeedEntries(fetchPage: FetchPage) {
  const [items, setItems] = useState<FeedItem[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController>(null);

  const load = useCallback(
    async (next?: string) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setPending(true);
      setError("");
      try {
        const page = await fetchPage(controller.signal, next);
        if (!controller.signal.aborted) {
          setItems((previous) =>
            next
              ? [
                  ...new Map(
                    [...(previous ?? []), ...page.items].map((item) => [
                      item._id,
                      item,
                    ]),
                  ).values(),
                ]
              : page.items,
          );
          setCursor(page.nextCursor);
        }
      } catch {
        if (!controller.signal.aborted)
          setError("Couldn't load these posts or comments.");
      } finally {
        if (!controller.signal.aborted) {
          request.current = null;
          setPending(false);
        }
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    const initial = new AbortController();
    request.current = initial;
    void fetchPage(initial.signal)
      .then((page) => {
        if (!initial.signal.aborted) {
          setItems(page.items);
          setCursor(page.nextCursor);
        }
      })
      .catch(() => {
        if (!initial.signal.aborted)
          setError("Couldn't load these posts or comments.");
      })
      .finally(() => {
        if (request.current === initial) request.current = null;
      });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [fetchPage]);

  return { items, setItems, cursor, pending, error, load };
}

function PageControls({
  entries,
  empty,
}: {
  entries: ReturnType<typeof useFeedEntries>;
  empty: string;
}) {
  if (entries.error)
    return (
      <div className="flex items-center gap-3">
        <p role="alert" className="text-sm text-destructive">
          {entries.error}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void entries.load(entries.cursor ?? undefined)}
        >
          Retry
        </Button>
      </div>
    );
  if (!entries.items)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  if (!entries.items.length && !entries.cursor)
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    entries.cursor && (
      <Button
        variant="outline"
        disabled={entries.pending}
        onClick={() => void entries.load(entries.cursor ?? undefined)}
      >
        {entries.pending ? "Loading…" : "Load more"}
      </Button>
    )
  );
}

function Timeline() {
  const entries = useFeedEntries(feedService.list);
  return (
    <>
      <h1 className="text-2xl font-semibold">Friends feed</h1>
      <p className="text-sm text-muted-foreground">
        Posts are visible to their authors and their friends.
      </p>
      {entries.items && (
        <FeedComposer
          label="Write a post"
          submitLabel="Publish post"
          maxLength={2000}
          publish={async (content, id) => {
            const post = await feedService.create(content, id);
            entries.setItems((previous) => [
              post,
              ...(previous ?? []).filter(({ _id }) => _id !== post._id),
            ]);
          }}
        />
      )}
      {entries.items?.map((post) => (
        <PostCard
          key={post._id}
          post={post}
          onDelete={() =>
            entries.setItems((previous) =>
              previous?.filter(({ _id }) => _id !== post._id),
            )
          }
        />
      ))}
      <PageControls
        entries={entries}
        empty="No posts yet. Share something with your friends."
      />
    </>
  );
}

function Comments({ postId }: { postId: string }) {
  const load = useCallback(
    (signal: AbortSignal, cursor?: string) =>
      feedService.comments(postId, signal, cursor),
    [postId],
  );
  const entries = useFeedEntries(load);
  return (
    <section className="space-y-4" aria-label="Post comments">
      <h2 className="text-lg font-semibold">Comments</h2>
      {entries.items && (
        <FeedComposer
          label="Write a comment"
          submitLabel="Post comment"
          maxLength={1000}
          publish={async (content, id) => {
            const comment = await feedService.comment(postId, content, id);
            entries.setItems((previous) => [
              comment,
              ...(previous ?? []).filter(({ _id }) => _id !== comment._id),
            ]);
          }}
        />
      )}
      {entries.items?.map((comment) => (
        <article
          key={comment._id}
          className="space-y-2 rounded-lg border bg-card p-4"
        >
          <FeedByline item={comment} />
          <p className="whitespace-pre-wrap wrap-break-word text-sm">
            {comment.content}
          </p>
        </article>
      ))}
      <PageControls entries={entries} empty="No comments yet." />
    </section>
  );
}

function PostDetail({ postId }: { postId: string }) {
  const [post, setPost] = useState<FeedItem>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    const request = new AbortController();
    void feedService
      .get(postId, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setPost(value);
      })
      .catch((failure) => {
        if (request.signal.aborted) return;
        const status = isAxiosError(failure)
          ? failure.response?.status
          : undefined;
        setError(
          status === 404 || status === 400
            ? "This post is unavailable."
            : "Couldn't load the post.",
        );
      });
    return () => request.abort();
  }, [postId, retry]);

  if (error)
    return (
      <div className="flex items-center gap-3">
        <p role="alert" className="text-sm">
          {error}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setError("");
            setRetry((value) => value + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (!post)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading post…
      </p>
    );
  return (
    <>
      <h1 className="text-2xl font-semibold">Post</h1>
      <PostCard
        post={post}
        showComments={false}
        onDelete={() => navigate("/feed", { replace: true })}
      />
      <Comments postId={postId} />
    </>
  );
}

export default function FeedPage() {
  const { postId } = useParams();
  return (
    <main className="mx-auto min-h-svh max-w-2xl space-y-4 px-4 py-6">
      <Button asChild variant="ghost" size="sm">
        <Link to={postId ? "/feed" : "/"}>
          <ArrowLeft /> {postId ? "Friends feed" : "Back to chats"}
        </Link>
      </Button>
      {postId ? <PostDetail key={postId} postId={postId} /> : <Timeline />}
    </main>
  );
}
