import type { HistoryDirection, Message, MessageWindow } from "@/types/chat";

export const compareMessages = (a: Message, b: Message) =>
  (a.sequence ?? 0) - (b.sequence ?? 0) || a._id.localeCompare(b._id);

export const messageWindowLimit = 500;

/** Keep a contiguous window. Evicted edges become fetchable cursors. */
export function boundMessageWindow(
  page: MessageWindow,
  edge: "older" | "newer" = "newer",
): MessageWindow {
  if (page.items.length <= messageWindowLimit) return page;
  const items =
    edge === "older"
      ? page.items.slice(0, messageWindowLimit)
      : page.items.slice(-messageWindowLimit);
  return {
    ...page,
    items,
    ...(edge === "older"
      ? { newerCursor: items.at(-1)!._id }
      : { nextCursor: items[0]._id, hasMore: true }),
  };
}

export function mergeHistoryPage(
  current: MessageWindow | undefined,
  incoming: Message[],
  cursor: string | null,
  direction: HistoryDirection,
): MessageWindow {
  const items = new Map(
    (direction === "latest" ? [] : (current?.items ?? [])).map((message) => [
      message._id,
      message,
    ]),
  );
  if (direction === "latest" && incoming.length) {
    for (const message of current?.items ?? []) {
      if (compareMessages(message, incoming.at(-1)!) > 0)
        items.set(message._id, message);
    }
  }
  for (const message of incoming) {
    const old = items.get(message._id);
    if (!old || (old.revision ?? 0) < (message.revision ?? 0))
      items.set(message._id, message);
  }
  return boundMessageWindow(
    {
      items: [...items.values()].sort(compareMessages),
      nextCursor: direction === "newer" ? current?.nextCursor : cursor,
      hasMore: direction === "newer" ? !!current?.nextCursor : !!cursor,
      newerCursor:
        direction === "newer"
          ? cursor
          : direction === "latest"
            ? null
            : current?.newerCursor,
    },
    direction === "older" ? "older" : "newer",
  );
}
