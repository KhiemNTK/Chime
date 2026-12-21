import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { authService, type DeviceSession } from "@/services/authService";

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export default function DeviceSessions({ onClose }: { onClose: () => void }) {
  const [sessions, setSessions] = useState<DeviceSession[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<DeviceSession>();

  useEffect(() => {
    const controller = new AbortController();
    void authService
      .listSessions(undefined, controller.signal)
      .then((page) => {
        setSessions(page.items);
        setCursor(page.nextCursor);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Couldn't load device sessions.");
      });
    return () => controller.abort();
  }, [reload]);

  const loadMore = async () => {
    if (!cursor || pending) return;
    setPending(true);
    setError("");
    try {
      const page = await authService.listSessions(cursor);
      setSessions((current) => [...(current ?? []), ...page.items]);
      setCursor(page.nextCursor);
    } catch {
      setError("Couldn't load more sessions. Try again.");
    } finally {
      setPending(false);
    }
  };

  const revoke = async () => {
    if (!selected || pending) return;
    setPending(true);
    setError("");
    try {
      await authService.revokeSession(selected.id);
      setSessions((current) => current?.filter(({ id }) => id !== selected.id));
      setStatus(`Signed out ${selected.deviceName}.`);
      setSelected(undefined);
    } catch {
      setError("Couldn't sign out that session. Try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Device sessions</DialogTitle>
          <DialogDescription>
            Review where you are signed in and sign out a browser remotely.
          </DialogDescription>
        </DialogHeader>
        {status && (
          <p role="status" className="text-sm">
            {status}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!sessions &&
          (error ? (
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                setReload((value) => value + 1);
              }}
            >
              Retry
            </Button>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Loading sessions…
            </p>
          ))}
        {sessions?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No sessions on this page.
          </p>
        )}
        {sessions && sessions.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {sessions.map((session) => (
              <li
                key={session.id}
                className="flex flex-wrap items-start gap-3 p-3"
              >
                <Monitor
                  aria-hidden
                  className="mt-0.5 size-4 text-muted-foreground"
                />
                <div className="min-w-40 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {session.deviceName}
                    {session.current && (
                      <span className="rounded-md bg-muted px-2 py-0.5 text-xs">
                        This browser
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Signed in{" "}
                    <time dateTime={session.createdAt}>
                      {dateTime.format(new Date(session.createdAt))}
                    </time>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Last verified{" "}
                    <time dateTime={session.lastActiveAt}>
                      {dateTime.format(new Date(session.lastActiveAt))}
                    </time>
                  </p>
                </div>
                {!session.current && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending || !!selected}
                    aria-label={`Sign out ${session.deviceName}, signed in ${dateTime.format(new Date(session.createdAt))}`}
                    onClick={() => {
                      setSelected(session);
                      setError("");
                      setStatus("");
                    }}
                  >
                    Sign out
                  </Button>
                )}
                {selected?.id === session.id && (
                  <div className="w-full space-y-2 rounded-md bg-muted p-3">
                    <p className="text-sm">
                      Sign out this browser and disconnect its open tabs?
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => setSelected(undefined)}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        onClick={() => void revoke()}
                      >
                        {pending ? "Signing out…" : "Confirm sign out"}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {cursor && (
          <Button
            variant="outline"
            disabled={pending || !!selected}
            onClick={() => void loadMore()}
          >
            Load more
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
