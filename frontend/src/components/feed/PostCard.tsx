import { useState } from "react";
import { Link } from "react-router";
import { MessageSquare, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import UserAvatar from "@/components/chat/UserAvatar";
import { useAuthStore } from "@/stores/useAuthStore";
import { feedService, type FeedItem } from "@/services/feedService";
import SharePostDialog from "./SharePostDialog";

export function FeedByline({ item }: { item: FeedItem }) {
  const name =
    item.author.displayName || item.author.username || "Unknown user";
  return (
    <div className="flex items-center gap-3">
      <UserAvatar
        type="sidebar"
        name={name}
        avatarUrl={item.author.avatarUrl ?? undefined}
      />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{name}</p>
        <time
          dateTime={item.createdAt}
          className="block text-xs text-muted-foreground"
        >
          {new Date(item.createdAt).toLocaleString()}
        </time>
      </div>
    </div>
  );
}

export function PostCard({
  post,
  showComments = true,
  onDelete,
}: {
  post: FeedItem;
  showComments?: boolean;
  onDelete: () => void;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const userId = useAuthStore((state) => state.user?._id);

  const remove = async () => {
    setRemoving(true);
    setError("");
    try {
      await feedService.remove(post._id);
      setDeleteOpen(false);
      onDelete();
    } catch {
      setError("Couldn't delete the post. Try again.");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <article className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <FeedByline item={post} />
        {userId === post.author._id && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setError("");
              setDeleteOpen(true);
            }}
          >
            Delete post
          </Button>
        )}
      </div>
      <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed">
        {post.content}
      </p>
      <div className="flex flex-wrap gap-2">
        {showComments && (
          <Button asChild variant="outline" size="sm">
            <Link to={`/feed/${post._id}`}>
              <MessageSquare /> Comments
            </Link>
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={() => setShareOpen(true)}>
          <Share2 /> Share to chat
        </Button>
      </div>
      {shareOpen && (
        <SharePostDialog
          postId={post._id}
          onClose={() => setShareOpen(false)}
        />
      )}
      {deleteOpen && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !removing) setDeleteOpen(false);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete this post?</DialogTitle>
              <DialogDescription>
                The post and its comments will become unavailable, including
                from shared links.
              </DialogDescription>
            </DialogHeader>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={removing}
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={removing}
                onClick={() => void remove()}
              >
                {removing ? "Deleting…" : "Delete post"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </article>
  );
}
