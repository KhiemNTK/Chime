export type TimelinePosition = {
  messageId: string;
  offset: number;
  atBottom: boolean;
};
const positions = new Map<string, TimelinePosition>();

export const timelinePositions = {
  get: (key: string) => positions.get(key),
  set(key: string, position: TimelinePosition) {
    positions.delete(key);
    positions.set(key, position);
    if (positions.size > 20) positions.delete(positions.keys().next().value!);
  },
  clear(userId: string) {
    for (const key of positions.keys())
      if (key.startsWith(userId + ":")) positions.delete(key);
  },
};
