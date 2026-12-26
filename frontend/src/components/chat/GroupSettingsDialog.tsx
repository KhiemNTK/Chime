import { useConversationPermissions } from "@/hooks/useConversationPermissions";
import { isAxiosError } from "axios";
import { Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { chatService } from "@/services/chatService";
import { friendService } from "@/services/friendService";
import { useAuthStore } from "@/stores/useAuthStore";
import { useChatStore } from "@/stores/useChatStore";
import type { Conversation, GroupAction } from "@/types/chat";
import type { Friend } from "@/types/user";
import UserAvatar from "./UserAvatar";

type Confirmation = {
  change: GroupAction;
  title: string;
  button: string;
  success: string;
};

const selectClass =
  "h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

function GroupSettings({
  conversation,
  onLeft,
}: {
  conversation: Conversation;
  onLeft: () => void;
}) {
  const userId = useAuthStore((state) => state.user?._id);
  const ownerId = conversation.group?.ownerId ?? conversation.group?.createdBy;
  const permissions = useConversationPermissions();
  const isOwner = permissions.renameGroup;
  const [friends, setFriends] = useState<Friend[]>();
  const [friendsError, setFriendsError] = useState(false);
  const [friendsAttempt, setFriendsAttempt] = useState(0);
  const [nameDraft, setNameDraft] = useState<string>();
  const [inviteeId, setInviteeId] = useState("");
  const [nextOwnerId, setNextOwnerId] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!isOwner) return;
    const controller = new AbortController();
    void friendService
      .listFriends(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setFriends(list);
          setFriendsError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFriendsError(true);
      });
    return () => controller.abort();
  }, [isOwner, friendsAttempt]);

  const name = nameDraft ?? conversation.group?.name ?? "";
  const members = conversation.participants;
  const memberIds = new Set(members.map(({ _id }) => _id));
  const candidates =
    friends?.filter((friend) => !memberIds.has(friend._id)) ?? [];
  const nextOwner = members.find(
    (member) => member._id === nextOwnerId && member._id !== userId,
  );
  const canLeave = permissions.leaveGroup;

  const applyChange = async (change: GroupAction, success: string) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const update = await chatService.manageGroup(conversation._id, change);
      if (useAuthStore.getState().user?._id !== userId) return;
      const { refreshGroup, removeGroupAccess } = useChatStore.getState();
      if (update.left) {
        removeGroupAccess(update);
        onLeft();
      } else {
        await refreshGroup(update);
      }
      if (change.action === "rename") setNameDraft(undefined);
      if (change.action === "add-members") setInviteeId("");
      setConfirmation(undefined);
      toast.success(success);
    } catch (cause) {
      const detail = isAxiosError<{ message?: string }>(cause)
        ? cause.response?.data?.message
        : undefined;
      setError(detail ?? "Couldn't update the group. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {isOwner && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void applyChange(
              { action: "rename", name: name.trim() },
              "Group name updated.",
            );
          }}
        >
          <Label htmlFor="settings-group-name">Group name</Label>
          <div className="flex gap-2">
            <Input
              id="settings-group-name"
              value={name}
              maxLength={100}
              onChange={(event) => setNameDraft(event.target.value)}
              disabled={busy}
              required
            />
            <Button
              type="submit"
              size="sm"
              disabled={
                busy || !name.trim() || name.trim() === conversation.group?.name
              }
            >
              Save name
            </Button>
          </div>
        </form>
      )}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Members ({members.length})</h3>
        <ul className="max-h-56 space-y-1 overflow-y-auto">
          {members.map((member) => {
            const displayName = member.displayName || "Unavailable account";
            return (
              <li
                key={member._id}
                className="flex items-center gap-3 rounded-md border px-2.5 py-2"
              >
                <UserAvatar
                  type="chat"
                  name={displayName}
                  avatarUrl={member.avatarUrl ?? undefined}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {displayName}
                    {member._id === userId ? " (you)" : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {member._id === ownerId ? "Owner" : "Member"}
                  </p>
                </div>
                {isOwner && member._id !== userId && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-label={`Remove ${displayName}`}
                    disabled={busy}
                    onClick={() =>
                      setConfirmation({
                        change: {
                          action: "remove-member",
                          memberId: member._id,
                        },
                        title: `Remove ${displayName} from the group?`,
                        button: "Remove member",
                        success: "Member removed.",
                      })
                    }
                  >
                    Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {isOwner && (
        <div className="space-y-4">
          <section className="space-y-2">
            <Label htmlFor="group-invitee">Add a friend</Label>
            {friendsError ? (
              <div className="flex items-center justify-between gap-2">
                <p role="status" className="text-sm text-muted-foreground">
                  Couldn't load friends.
                </p>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setFriendsAttempt((value) => value + 1)}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <select
                  id="group-invitee"
                  className={selectClass}
                  value={inviteeId}
                  onChange={(event) => setInviteeId(event.target.value)}
                  disabled={busy || !candidates.length || members.length >= 100}
                >
                  <option value="">
                    {members.length >= 100
                      ? "Group is full"
                      : !friends
                        ? "Loading friends…"
                        : candidates.length
                          ? "Choose a friend"
                          : "No friends to add"}
                  </option>
                  {candidates.map((friend) => (
                    <option key={friend._id} value={friend._id}>
                      {friend.displayName}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  disabled={
                    busy ||
                    members.length >= 100 ||
                    !candidates.some(({ _id }) => _id === inviteeId)
                  }
                  onClick={() =>
                    void applyChange(
                      { action: "add-members", memberIds: [inviteeId] },
                      "Member added.",
                    )
                  }
                >
                  Add member
                </Button>
              </div>
            )}
          </section>
          {members.length > 1 && (
            <section className="space-y-2">
              <Label htmlFor="next-group-owner">Transfer ownership</Label>
              <div className="flex gap-2">
                <select
                  id="next-group-owner"
                  className={selectClass}
                  value={nextOwnerId}
                  onChange={(event) => setNextOwnerId(event.target.value)}
                  disabled={busy}
                >
                  <option value="">Choose a new owner</option>
                  {members
                    .filter(({ _id }) => _id !== userId)
                    .map((member) => (
                      <option key={member._id} value={member._id}>
                        {member.displayName || "Unavailable account"}
                      </option>
                    ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !nextOwner}
                  onClick={() => {
                    if (nextOwner)
                      setConfirmation({
                        change: {
                          action: "transfer-owner",
                          memberId: nextOwner._id,
                        },
                        title: `Transfer ownership to ${nextOwner.displayName || "this member"}?`,
                        button: "Confirm transfer",
                        success: "Ownership transferred.",
                      });
                  }}
                >
                  Transfer
                </Button>
              </div>
            </section>
          )}
        </div>
      )}

      <div className="space-y-3 border-t pt-4">
        {canLeave ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              setConfirmation({
                change: { action: "leave" },
                title: "Leave this group?",
                button: "Confirm leave",
                success: "You left the group.",
              })
            }
          >
            Leave group
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            Transfer ownership before leaving the group.
          </p>
        )}
        {confirmation && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm font-medium">{confirmation.title}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmation(undefined)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void applyChange(confirmation.change, confirmation.success)
                }
              >
                {confirmation.button}
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export default function GroupSettingsDialog({
  conversation,
}: {
  conversation: Conversation;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Open group settings"
          title="Group settings"
        >
          <Settings2 />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Group settings</DialogTitle>
          <DialogDescription>{conversation.group?.name}</DialogDescription>
        </DialogHeader>
        {open && (
          <GroupSettings
            conversation={conversation}
            onLeft={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
