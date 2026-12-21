import { isAxiosError } from "axios";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { channelService } from "@/services/channelService";
import { chatService } from "@/services/chatService";
import { useAuthStore } from "@/stores/useAuthStore";
import type { ChannelSummary, ChannelVisibility, Participant } from "@/types/chat";

export type ChannelEdit =
  | { mode: "create" }
  | { mode: "rename" | "members"; channel: ChannelSummary };

export default function ChannelEditor({ groupId, edit, onClose, onSaved }: {
  groupId: string;
  edit: ChannelEdit;
  onClose: () => void;
  onSaved: (channel: ChannelSummary, created: boolean) => void;
}) {
  const userId = useAuthStore((state) => state.user?._id);
  const [name, setName] = useState(edit.mode === "create" ? "" : edit.channel.name);
  const [visibility, setVisibility] = useState<ChannelVisibility>("group");
  const [memberIds, setMemberIds] = useState(() => new Set(edit.mode === "members" ? edit.channel.memberIds : []));
  const [members, setMembers] = useState<Participant[]>();
  const [rosterError, setRosterError] = useState(false);
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const showMembers = edit.mode === "members" || (edit.mode === "create" && visibility === "private");

  useEffect(() => {
    if (!showMembers) return;
    const request = new AbortController();
    void chatService.fetchConversation(groupId, request.signal).then((group) => {
      setMembers(group.participants);
      setRosterError(false);
    }).catch(() => {
      if (!request.signal.aborted) setRosterError(true);
    });
    return () => request.abort();
  }, [groupId, showMembers, rosterAttempt]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const selected = [...memberIds].filter((id) => members?.some((member) => member._id === id));
      const channel = edit.mode === "create"
        ? await channelService.create(groupId, name, visibility, selected)
        : await channelService.update(groupId, edit.channel.id, edit.mode === "rename"
          ? { action: "rename", name }
          : { action: "set-members", memberIds: selected });
      onSaved(channel, edit.mode === "create");
    } catch (cause) {
      setError(isAxiosError<{ message?: string }>(cause)
        ? cause.response?.data?.message ?? "Could not save the channel."
        : "Could not save the channel.");
    } finally {
      setSubmitting(false);
    }
  };

  const title = edit.mode === "create" ? "Create channel" : edit.mode === "rename" ? "Rename channel" : "Manage channel members";

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{edit.mode === "members" ? edit.channel.name : "Organize your group's discussions by topic."}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          {edit.mode !== "members" && (
            <div className="space-y-2">
              <Label htmlFor="channel-name">Channel name</Label>
              <Input id="channel-name" value={name} maxLength={40} required onChange={(event) => setName(event.target.value)} />
            </div>
          )}
          {edit.mode === "create" && (
            <div className="space-y-2">
              <Label htmlFor="channel-visibility">Access</Label>
              <select id="channel-visibility" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={visibility}
                onChange={(event) => setVisibility(event.target.value === "private" ? "private" : "group")}>
                <option value="group">Everyone in the group</option>
                <option value="private">Selected members</option>
              </select>
            </div>
          )}
          {showMembers && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Channel members</legend>
              <p className="text-xs text-muted-foreground">Selected members can read the channel history. The group owner always has access.</p>
              {rosterError ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setRosterAttempt((attempt) => attempt + 1)}>Retry loading members</Button>
              ) : members ? (
                <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-2">
                  {members.map((member) => (
                    <label key={member._id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" disabled={member._id === userId || submitting}
                        checked={member._id === userId || memberIds.has(member._id)}
                        onChange={({ target }) => setMemberIds((previous) => {
                          const next = new Set(previous);
                          if (target.checked) next.add(member._id);
                          else next.delete(member._id);
                          return next;
                        })} />
                      <span className="truncate">{member.displayName || member.username || "Member"}</span>
                    </label>
                  ))}
                </div>
              ) : <p role="status" className="text-sm text-muted-foreground">Loading members…</p>}
            </fieldset>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
            <Button type="submit" disabled={submitting || (showMembers && (!members || rosterError))}>
              {submitting ? "Saving…" : edit.mode === "create" ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
