const isId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data?.json();
  } catch {
    return;
  }
  if (!isId(data?.conversationId) || !isId(data?.messageId)) return;
  event.waitUntil(self.registration.showNotification("Chime", {
    body: data.mention === true ? "You were mentioned in a conversation." : "You have a new unread message.",
    tag: `chime-${data.messageId}`,
    data: { conversationId: data.conversationId },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const conversationId = event.notification.data?.conversationId;
  if (!isId(conversationId)) return;
  event.waitUntil((async () => {
    const url = new URL(self.registration.scope);
    url.searchParams.set("conversation", conversationId);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => {
      const current = new URL(client.url);
      return current.origin === url.origin && current.pathname === url.pathname;
    });
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: "chime:open-conversation", conversationId });
    } else {
      await self.clients.openWindow(url.href);
    }
  })());
});
