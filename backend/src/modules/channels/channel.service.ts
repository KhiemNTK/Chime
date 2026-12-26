import {
  assertAllowed,
  conversationSubject,
  defineAbility,
} from '#app/modules/authorization/ability';
import mongoose, { type ClientSession } from 'mongoose';
import Conversation from '#app/modules/conversations/conversation.model';
import { normalizeUnreadCounts } from '#app/modules/messages/message-presentation';
import type { ConversationDocument, EntityId } from '#app/types/database';
import { HttpError } from '#app/shared/http-error';
import { isDuplicateKey } from '#app/libs/mongoErrors';
import { recordConversationChange } from '#app/modules/sync/conversation-change.service';
import type {
  ChannelSummary,
  CreateChannelInput,
  UpdateChannelInput,
} from '#app/modules/channels/dto/channel.dto';

export const maxGroupChannels = 20;

export type ChannelMembershipChange = {
  conversationId: string;
  revision: number;
  members: string[];
  removed: string[];
};

const rootGroup = (groupId: EntityId, userId: EntityId) => ({
  _id: groupId,
  type: 'group',
  'channel.groupId': { $exists: false },
  'participants.userId': userId,
});

export const loadGroupSearchScope = async (groupId: EntityId, userId: EntityId) => {
  const conversations = await Conversation.find({
    type: 'group',
    'participants.userId': userId,
    $or: [{ _id: groupId, 'channel.groupId': { $exists: false } }, { 'channel.groupId': groupId }],
  })
    .select('channel.groupId group.name')
    .limit(maxGroupChannels + 1)
    .maxTimeMS(1000)
    .lean();
  const scope = new Map(
    conversations.map(
      ({ _id, group, channel }) =>
        [String(_id), channel ? (group?.name ?? 'Channel') : 'General'] as const,
    ),
  );
  if (!scope.has(String(groupId))) throw new HttpError(404, 'Group not found');
  return scope;
};

const ownerOf = (group?: { ownerId?: EntityId | null; createdBy?: EntityId | null } | null) =>
  String(group?.ownerId ?? group?.createdBy);

const participantIds = (conversation: { participants: { userId: EntityId }[] }) =>
  conversation.participants.map(({ userId }) => String(userId));

const channelSummary = (
  channel: Pick<
    ConversationDocument,
    '_id' | 'channel' | 'group' | 'messageSequence' | 'participants'
  > & {
    unreadCounts?: Map<string, number> | Record<string, number> | null;
  },
  userId: EntityId,
  canManage: boolean,
): ChannelSummary => {
  if (!channel.channel || !channel.group) throw new Error('Invalid discussion channel');
  const { visibility } = channel.channel;
  return {
    id: String(channel._id),
    name: channel.group.name,
    visibility,
    unreadCount: normalizeUnreadCounts(channel.unreadCounts)[String(userId)] ?? 0,
    messageSequence: channel.messageSequence ?? 0,
    ...(canManage && visibility === 'private' ? { memberIds: participantIds(channel) } : {}),
  };
};

export const listChannels = async (groupId: EntityId, userId: EntityId) => {
  const group = await Conversation.findOne(rootGroup(groupId, userId))
    .select('type participants group')
    .lean();
  if (!group?.group) throw new HttpError(404, 'Group not found');
  const canManage = defineAbility({ id: userId }).can('createChannel', conversationSubject(group));
  const channels = await Conversation.find({
    'channel.groupId': groupId,
    'participants.userId': userId,
  })
    .select(`channel group.name participants.userId unreadCounts.${userId} messageSequence`)
    .sort({ 'channel.nameKey': 1 })
    .limit(maxGroupChannels)
    .lean();
  return {
    canManage,
    channels: channels.map((channel) => channelSummary(channel, userId, canManage)),
  };
};

const privateMembers = (group: ConversationDocument, ids: string[]) => {
  const allowed = new Set(participantIds(group));
  if (ids.some((id) => !allowed.has(id)))
    throw new HttpError(400, 'Channel members must belong to the group');
  return [...new Set([ownerOf(group.group), ...ids])];
};

const runChannelChange = async <T>(
  groupId: EntityId,
  userId: EntityId,
  run: (group: ConversationDocument, session: ClientSession) => Promise<T>,
) => {
  try {
    return await mongoose.connection.transaction(async (session) => {
      const group = await Conversation.findOne(rootGroup(groupId, userId)).session(session);
      if (!group?.group) throw new HttpError(404, 'Group not found');
      assertAllowed(
        { id: userId },
        'createChannel',
        conversationSubject(group),
        'Only the group owner can manage channels',
      );
      // Serialize membership changes, owner transfers and concurrent channel creation on the parent.
      await Conversation.updateOne(
        { _id: group._id },
        { $inc: { channelVersion: 1 } },
        { session, timestamps: false },
      );
      return run(group, session);
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new HttpError(409, 'A channel with that name already exists');
    throw error;
  }
};

export const createChannel = (groupId: EntityId, userId: EntityId, input: CreateChannelInput) =>
  runChannelChange(groupId, userId, async (group, session) => {
    const count = await Conversation.countDocuments({ 'channel.groupId': groupId }).session(
      session,
    );
    if (count >= maxGroupChannels)
      throw new HttpError(409, `A group can have up to ${maxGroupChannels} channels`);
    const members =
      input.visibility === 'private'
        ? privateMembers(group, input.memberIds)
        : participantIds(group);
    const channel = new Conversation({
      type: 'group',
      group: { name: input.name, createdBy: userId, ownerId: userId, revision: 0 },
      channel: { groupId, nameKey: input.name.toLowerCase(), visibility: input.visibility },
      participants: members.map((id) => ({ userId: id })),
    });
    await channel.save({ session });
    await recordConversationChange(groupId, 'state', session);
    return { channel: channelSummary(channel, userId, true), members };
  });

function setMembership(channel: ConversationDocument, members: string[]) {
  const allowed = new Set(members);
  const current = new Map(channel.participants.map((member) => [String(member.userId), member]));
  const removed = [...current.keys()].filter((id) => !allowed.has(id));
  if (removed.length || members.some((id) => !current.has(id))) {
    channel.set(
      'participants',
      members.map((id) => current.get(id) ?? { userId: id }),
    );
    channel.seenBy = channel.seenBy.filter((id) => allowed.has(String(id)));
    for (const id of removed) channel.unreadCounts?.delete(id);
  }
  return removed;
}

const saveChannelChange = async (
  channel: ConversationDocument,
  members: string[],
  removed: string[],
  session: ClientSession,
): Promise<ChannelMembershipChange> => {
  if (!channel.group) throw new Error('Channel metadata is missing');
  channel.group.revision = (channel.group.revision ?? 0) + 1;
  await channel.save({ session });
  await recordConversationChange(channel._id, 'state', session);
  return {
    conversationId: String(channel._id),
    revision: channel.group.revision,
    members,
    removed,
  };
};

export const updateChannel = (
  groupId: EntityId,
  channelId: EntityId,
  userId: EntityId,
  input: UpdateChannelInput,
) =>
  runChannelChange(groupId, userId, async (group, session) => {
    const channel = await Conversation.findOne({
      _id: channelId,
      'channel.groupId': groupId,
    }).session(session);
    if (!channel?.channel || !channel.group) throw new HttpError(404, 'Channel not found');
    let members = participantIds(channel);
    let removed: string[] = [];
    if (input.action === 'rename') {
      assertAllowed({ id: userId }, 'renameChannel', conversationSubject(channel));
      channel.group.name = input.name;
      channel.channel.nameKey = input.name.toLowerCase();
    } else {
      if (channel.channel.visibility !== 'private')
        throw new HttpError(400, 'Group channels follow group membership');
      assertAllowed({ id: userId }, 'manageChannelMembers', conversationSubject(channel));
      members = privateMembers(group, input.memberIds);
      removed = setMembership(channel, members);
    }
    const change = await saveChannelChange(channel, members, removed, session);
    await recordConversationChange(groupId, 'state', session);
    return { channel: channelSummary(channel, userId, true), change };
  });

// Called inside the same transaction as the parent membership update.
export const syncGroupChannels = async (group: ConversationDocument, session: ClientSession) => {
  const members = participantIds(group);
  const allowed = new Set(members);
  const newOwner = group.group?.ownerId ?? group.group?.createdBy;
  const children = await Conversation.find({ 'channel.groupId': group._id }).session(session);
  const changes: ChannelMembershipChange[] = [];
  for (const channel of children) {
    if (!channel.group || !channel.channel) continue;
    const next =
      channel.channel.visibility === 'group'
        ? members
        : [
            ...new Set([...participantIds(channel), ...(newOwner ? [String(newOwner)] : [])]),
          ].filter((id) => allowed.has(id));
    const removed = setMembership(channel, next);
    if (newOwner && !channel.group.ownerId?.equals(newOwner)) channel.group.ownerId = newOwner;
    if (channel.isModified())
      changes.push(await saveChannelChange(channel, next, removed, session));
  }
  return changes;
};
