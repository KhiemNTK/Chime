import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  notificationService,
  supportsBrowserPush,
} from "@/services/notificationService";

type Device = {
  registration: ServiceWorkerRegistration;
  enabled: boolean;
  publicKey: string;
};

export default function NotificationSettings({
  onClose,
}: {
  onClose: () => void;
}) {
  const [device, setDevice] = useState<Device>();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("Checking this browser…");

  useEffect(() => {
    let active = true;
    const prepare = async () => {
      if (!supportsBrowserPush()) {
        setStatus(
          "Browser notifications are unavailable here. Open Chime over HTTPS in a browser that supports Web Push.",
        );
        return;
      }
      try {
        const config = await notificationService.getStatus();
        if (!active) return;
        if (!config.enabled) {
          setStatus("Browser notifications are unavailable on this server.");
          return;
        }
        const registration = await notificationService.prepareWorker();
        const subscription = await registration.pushManager.getSubscription();
        if (!active) return;
        setDevice({
          registration,
          enabled:
            config.registered &&
            !!subscription &&
            Notification.permission === "granted",
          publicKey: config.publicKey,
        });
        setStatus(
          Notification.permission === "denied"
            ? "Notifications are blocked in your browser settings."
            : "",
        );
      } catch {
        if (active)
          setStatus(
            "Couldn't load notification settings. Try opening them again.",
          );
      }
    };
    void prepare();
    return () => {
      active = false;
    };
  }, []);

  const toggle = async () => {
    if (!device || pending) return;
    setPending(true);
    setStatus("");
    try {
      if (device.enabled) {
        await notificationService.disable(device.registration);
        setDevice({ ...device, enabled: false });
      } else if (
        await notificationService.enable(device.registration, device.publicKey)
      ) {
        setDevice({ ...device, enabled: true });
      } else {
        setStatus(
          "Allow notifications in your browser to enable them on this device.",
        );
      }
    } catch {
      setStatus("Couldn't update notifications. Try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Browser notifications</DialogTitle>
          <DialogDescription>
            Get notified on this device about unread messages while offline and
            when you are mentioned.
          </DialogDescription>
        </DialogHeader>
        {status && (
          <p role="status" className="text-sm text-muted-foreground">
            {status}
          </p>
        )}
        {device && (
          <Button
            type="button"
            className="w-fit"
            disabled={
              pending ||
              (!device.enabled && Notification.permission === "denied")
            }
            onClick={() => void toggle()}
          >
            {pending
              ? "Saving…"
              : device.enabled
                ? "Turn off on this device"
                : "Enable on this device"}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
