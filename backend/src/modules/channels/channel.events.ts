import { io } from '#app/socket/index';
import { userRoom } from '#app/socket/conversationRooms';
import type { ChannelMembershipChange } from '#app/modules/channels/channel.service';

export const notifyChannelDirectory = (groupId: string, members: string[]) => {
  if (members.length)
    io.to([...new Set(members)].map(userRoom)).emit('channels-changed', { groupId });
};

export const publishChannelChanges = (groupId: string, changes: ChannelMembershipChange[]) => {
  for (const { conversationId, revision, members, removed } of changes) {
    const change = { conversationId, revision, groupId };
    if (members.length) io.to(members.map(userRoom)).emit('group-updated', change);
    if (removed.length) io.to(removed.map(userRoom)).emit('group-access-revoked', change);
  }
  notifyChannelDirectory(
    groupId,
    changes.flatMap(({ members, removed }) => [...members, ...removed]),
  );
};
