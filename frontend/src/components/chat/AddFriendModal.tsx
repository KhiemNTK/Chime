import { isAxiosError } from "axios";
import { UserRoundPlus } from "lucide-react";
import { Tabs } from "radix-ui";
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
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
import { SidebarGroupAction } from "@/components/ui/sidebar";
import { friendService, type FriendDirectory } from "@/services/friendService";
import { useSocketStore } from "@/stores/useSocketStore";
import type { Friend } from "@/types/user";
import UserAvatar from "./UserAvatar";

const tabClass =
  "rounded-md px-2 py-1.5 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm";

type SearchResult =
  | { query: string; user: Friend | null }
  | { query: string; error: string };

type DirectoryState = {
  revision: number;
  data?: FriendDirectory;
  error?: string;
};

const getErrorMessage = (error: unknown, fallback: string) =>
  (isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message) ||
  fallback;

const PersonRow = ({
  person,
  children,
}: {
  person?: Friend | null;
  children?: ReactNode;
}) => (
  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <UserAvatar
        type="chat"
        name={person?.displayName ?? "Unavailable account"}
        avatarUrl={person?.avatarUrl ?? undefined}
      />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {person?.displayName ?? "Unavailable account"}
        </p>
        {person && (
          <p className="truncate text-xs text-muted-foreground">
            @{person.username}
          </p>
        )}
      </div>
    </div>
    {children}
  </div>
);

const FriendDirectoryPanel = () => {
  const socket = useSocketStore((state) => state.socket);
  const [tab, setTab] = useState("find");
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState<DirectoryState>({ revision: -1 });
  const [username, setUsername] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<SearchResult>();
  const [pendingAction, setPendingAction] = useState<string>();

  const refresh = useCallback(() => setRevision((current) => current + 1), []);

  useEffect(() => {
    if (!socket) return;
    socket.on("friends-changed", refresh);
    socket.on("connect", refresh);
    return () => {
      socket.off("friends-changed", refresh);
      socket.off("connect", refresh);
    };
  }, [socket, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    void friendService
      .loadDirectory(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setDirectory({ revision, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setDirectory((previous) => ({
            ...previous,
            revision,
            error: getErrorMessage(
              error,
              "Couldn't load friends and requests.",
            ),
          }));
        }
      });
    return () => controller.abort();
  }, [revision]);

  const query = username.trim().toLowerCase();
  const result = searchResult?.query === query ? searchResult : undefined;
  const found = result && "user" in result ? result.user : undefined;
  const data = directory.data;
  const refreshing = directory.revision !== revision;
  const busy = Boolean(pendingAction) || refreshing;

  const search = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!query || searching) return;
    setSearching(true);
    setSearchResult(undefined);
    try {
      setSearchResult({
        query,
        user: await friendService.findByUsername(query),
      });
    } catch (error) {
      setSearchResult({
        query,
        error: getErrorMessage(error, "Couldn't search for that username."),
      });
    } finally {
      setSearching(false);
    }
  };

  const runAction = async (
    key: string,
    action: () => Promise<void>,
    success: string,
  ) => {
    if (busy) return;
    setPendingAction(key);
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(
        getErrorMessage(error, "Couldn't update the friend request."),
      );
    } finally {
      refresh();
      setPendingAction(undefined);
    }
  };

  const isFriend = found && data?.friends.some(({ _id }) => _id === found._id);
  const incoming =
    found && data?.received.some(({ from }) => from?._id === found._id);
  const outgoing = found && data?.sent.some(({ to }) => to?._id === found._id);
  const statusClass = "text-sm text-muted-foreground";

  return (
    <Tabs.Root value={tab} onValueChange={setTab} className="space-y-4">
      <Tabs.List
        aria-label="Friends"
        className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1"
      >
        <Tabs.Trigger className={tabClass} value="find">
          Find people
        </Tabs.Trigger>
        <Tabs.Trigger className={tabClass} value="requests">
          Requests{data?.received.length ? ` (${data.received.length})` : ""}
        </Tabs.Trigger>
        <Tabs.Trigger className={tabClass} value="friends">
          Friends
        </Tabs.Trigger>
      </Tabs.List>

      {directory.error && !refreshing && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/25 px-3 py-2">
          <p role="alert" className="text-sm text-destructive">
            {directory.error}
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}

      <Tabs.Content value="find" className="space-y-4 outline-none">
        <form className="space-y-2" onSubmit={(event) => void search(event)}>
          <Label htmlFor="friend-username">Username</Label>
          <div className="flex gap-2">
            <Input
              id="friend-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="Enter an exact username"
              autoComplete="off"
            />
            <Button type="submit" disabled={searching || !query}>
              {searching ? "Searching…" : "Search"}
            </Button>
          </div>
        </form>

        {result && "error" in result && (
          <p role="alert" className="text-sm text-destructive">
            {result.error}
          </p>
        )}
        {found === null && (
          <p role="status" className={statusClass}>
            No account found for @{query}.
          </p>
        )}
        {found && (
          <PersonRow person={found}>
            {isFriend ? (
              <span className={statusClass}>Already friends</span>
            ) : incoming ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTab("requests")}
              >
                View request
              </Button>
            ) : outgoing ? (
              <span className={statusClass}>Request sent</span>
            ) : (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    "send",
                    () => friendService.sendRequest(found._id),
                    "Friend request sent.",
                  )
                }
              >
                {pendingAction === "send" ? "Sending…" : "Send request"}
              </Button>
            )}
          </PersonRow>
        )}
      </Tabs.Content>

      <Tabs.Content value="requests" className="space-y-5 outline-none">
        {!data && refreshing && (
          <p role="status" className={statusClass}>
            Loading requests…
          </p>
        )}
        {data && (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Received</h3>
              {data.received.length === 0 && (
                <p className={statusClass}>No incoming requests.</p>
              )}
              {data.received.map((request) => (
                <div key={request._id} className="space-y-1">
                  <PersonRow person={request.from}>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            `decline-${request._id}`,
                            () =>
                              friendService.respondToRequest(
                                request._id,
                                "decline",
                              ),
                            "Friend request declined.",
                          )
                        }
                      >
                        {pendingAction === `decline-${request._id}`
                          ? "Declining…"
                          : "Decline"}
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy || !request.from}
                        onClick={() =>
                          void runAction(
                            `accept-${request._id}`,
                            () =>
                              friendService.respondToRequest(
                                request._id,
                                "accept",
                              ),
                            "Friend request accepted.",
                          )
                        }
                      >
                        {pendingAction === `accept-${request._id}`
                          ? "Accepting…"
                          : "Accept"}
                      </Button>
                    </div>
                  </PersonRow>
                  {request.message && (
                    <p className="break-words px-3 text-sm text-muted-foreground">
                      {request.message}
                    </p>
                  )}
                </div>
              ))}
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Sent</h3>
              {data.sent.length === 0 && (
                <p className={statusClass}>No outgoing requests.</p>
              )}
              {data.sent.map((request) => (
                <PersonRow key={request._id} person={request.to}>
                  <span className={statusClass}>Pending</span>
                </PersonRow>
              ))}
            </section>
          </>
        )}
      </Tabs.Content>

      <Tabs.Content value="friends" className="space-y-2 outline-none">
        {!data && refreshing && (
          <p role="status" className={statusClass}>
            Loading friends…
          </p>
        )}
        {data?.friends.length === 0 && (
          <p className={statusClass}>No friends yet.</p>
        )}
        {data?.friends.map((friend) => (
          <PersonRow key={friend._id} person={friend} />
        ))}
      </Tabs.Content>
    </Tabs.Root>
  );
};

const AddFriendModal = () => (
  <Dialog>
    <DialogTrigger asChild>
      <SidebarGroupAction
        aria-label="Open friends"
        title="Friends"
        className="cursor-pointer"
      >
        <UserRoundPlus />
      </SidebarGroupAction>
    </DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Friends</DialogTitle>
        <DialogDescription>
          Find people by username and manage friend requests.
        </DialogDescription>
      </DialogHeader>
      <FriendDirectoryPanel />
    </DialogContent>
  </Dialog>
);

export default AddFriendModal;
