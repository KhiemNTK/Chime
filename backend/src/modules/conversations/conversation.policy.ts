import type { AbilityBuilder } from '@casl/ability';
import type { AppAbility } from '#app/modules/authorization/ability';

export const defineConversationRules = ({ can }: AbilityBuilder<AppAbility>, id: string) => {
  can(['read', 'sendMessage', 'scheduleMessage'], 'Conversation', { memberIds: id });
  const owner = { memberIds: id, ownerId: id, root: true };
  can(
    ['renameGroup', 'addMembers', 'removeMembers', 'transferOwnership', 'createChannel'],
    'Conversation',
    owner,
  );
  can('leaveGroup', 'Conversation', { memberIds: id, root: true, ownerId: { $ne: id } });
  can('leaveGroup', 'Conversation', { ...owner, memberCount: 1 });
  can('renameChannel', 'Conversation', { memberIds: id, ownerId: id, root: false });
  can('manageChannelMembers', 'Conversation', { memberIds: id, ownerId: id, private: true });
  can('sendMessage', 'Friendship', { memberIds: id, status: 'accepted' });
};
