import Conversation from '#app/modules/conversations/conversation.model';
import Friend from '#app/modules/friends/friend.model';
import { getSortedIds } from '#app/shared/identifiers';
import { HttpError } from '#app/shared/http-error';
import {
  conversationSubject,
  defineAbility,
  memberScope,
  type Actor,
  type Action,
} from '#app/modules/authorization/ability';

const actions = [
  'sendMessage',
  'scheduleMessage',
  'renameGroup',
  'addMembers',
  'removeMembers',
  'transferOwnership',
  'leaveGroup',
  'createChannel',
  'renameChannel',
  'manageChannelMembers',
] as const satisfies readonly Action[];

export const getConversationPermissions = async (actor: Actor, conversationId: string) => {
  const conversation = await Conversation.findOne({ _id: conversationId, ...memberScope(actor.id) })
    .select('type participants group channel')
    .lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found');
  const resource = conversationSubject(conversation);
  const ability = defineAbility(actor);
  const permissions = Object.fromEntries(
    actions.map((action) => [action, ability.can(action, resource)]),
  );
  if (conversation.channel) {
    const parent = await Conversation.findOne({
      _id: conversation.channel.groupId,
      ...memberScope(actor.id),
    })
      .select('type participants group')
      .lean();
    permissions.createChannel =
      !!parent && ability.can('createChannel', conversationSubject(parent));
  }
  if (conversation.type === 'direct') {
    const other = conversation.participants.find(
      ({ userId }) => String(userId) !== String(actor.id),
    );
    const [userA, userB] = getSortedIds(String(actor.id), String(other?.userId));
    const friendship =
      other &&
      conversation.participants.length === 2 &&
      (await Friend.exists({ userA, userB, status: 'accepted' }));
    permissions.sendMessage = permissions.scheduleMessage = !!friendship;
  }
  return permissions;
};
