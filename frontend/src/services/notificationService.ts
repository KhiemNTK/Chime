import api from "@/lib/axios";

type PushStatus =
  | { enabled: false; registered: false }
  | { enabled: true; registered: boolean; publicKey: string };

export const supportsBrowserPush = () =>
  window.isSecureContext &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

const convertKey = (key: string) => {
  const encoded = key.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(
    atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")),
    (character) => character.charCodeAt(0),
  );
};

export const notificationService = {
  async getStatus() {
    const { data } = await api.get<PushStatus>("/notifications/device");
    return data;
  },

  async prepareWorker() {
    const registration = await navigator.serviceWorker.register(
      `${import.meta.env.BASE_URL}push-worker.js`,
    );
    return registration.active ? registration : navigator.serviceWorker.ready;
  },

  async enable(registration: ServiceWorkerRegistration, publicKey: string) {
    if ((await Notification.requestPermission()) !== "granted") return false;
    const applicationServerKey = convertKey(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    const key = subscription?.options.applicationServerKey;
    if (
      key &&
      !new Uint8Array(key).every(
        (byte, index) => byte === applicationServerKey[index],
      )
    ) {
      await subscription?.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
    await api.put("/notifications/device", subscription.toJSON());
    return true;
  },

  async disable(registration: ServiceWorkerRegistration) {
    await api.delete("/notifications/device");
    const subscription = await registration.pushManager.getSubscription();
    await subscription?.unsubscribe().catch(() => undefined);
  },

  async getMuted(conversationId: string) {
    const { data } = await api.get<{ muted: boolean }>(
      `/conversations/${conversationId}/notifications`,
    );
    return data.muted;
  },

  async setMuted(conversationId: string, muted: boolean) {
    const { data } = await api.patch<{ muted: boolean }>(
      `/conversations/${conversationId}/notifications`,
      { muted },
    );
    return data.muted;
  },
};
