import { defineConversationRules } from '#app/modules/conversations/conversation.policy';
import { defineMessageRules } from '#app/modules/messages/message.policy';
import { defineFeedRules } from '#app/modules/feed/feed.policy';
import { defineSessionRules } from '#app/modules/auth/session.policy';
import {
  AbilityBuilder,
  createMongoAbility,
  subject,
  type MongoAbility,
  type ForcedSubject,
} from '@casl/ability';
import type { EntityId } from '#app/types/database';
import { HttpError } from '#app/shared/http-error';

export type Actor = { id: EntityId; role?: string | null };
export type Action =
  | 'read'
  | 'sendMessage'
  | 'scheduleMessage'
  | 'renameGroup'
  | 'addMembers'
  | 'removeMembers'
  | 'transferOwnership'
  | 'leaveGroup'
  | 'createChannel'
  | 'renameChannel'
  | 'manageChannelMembers'
  | 'edit'
  | 'delete'
  | 'cancel'
  | 'reviewReports'
  | 'resolveReport';
export type Resource =
  | 'Conversation'
  | 'Message'
  | 'Report'
  | 'Post'
  | 'Session'
  | 'ScheduledMessage'
  | 'Friendship';
type Facts = {
  type?: string;
  memberIds?: string[];
  ownerId?: string;
  senderId?: string;
  authorId?: string;
  userId?: string;
  friendIds?: string[];
  status?: string;
  root?: boolean;
  private?: boolean;
  deleted?: boolean;
  memberCount?: number;
};
type ResourceObject = { [K in Resource]: Facts & ForcedSubject<K> }[Resource];
export type AppAbility = MongoAbility<[Action, Resource | ResourceObject]>;

export type ConversationFacts = {
  type?: string;
  participants: { userId: EntityId }[];
  group?: { ownerId?: EntityId | null; createdBy?: EntityId | null } | null;
  channel?: { visibility: string } | null;
};

export const conversationSubject = (conversation: ConversationFacts) =>
  subject('Conversation', {
    type: conversation.type,
    memberIds: conversation.participants.map(({ userId }) => String(userId)),
    ownerId: String(conversation.group?.ownerId ?? conversation.group?.createdBy ?? ''),
    root: conversation.type === 'group' && !conversation.channel,
    private: conversation.channel?.visibility === 'private',
    memberCount: conversation.participants.length,
  });

export const defineAbility = (actor: Actor) => {
  const id = String(actor.id);
  const builder = new AbilityBuilder<AppAbility>(createMongoAbility);
  const { can, build } = builder;
  defineConversationRules(builder, id);
  defineMessageRules(builder, id);
  defineFeedRules(builder, id);
  defineSessionRules(builder, id);
  if (actor.role === 'moderator') can(['reviewReports', 'resolveReport'], 'Report');
  return build();
};

export const assertAllowed = (
  actor: Actor,
  action: Action,
  resource: Parameters<AppAbility['can']>[1],
  message = 'Access denied',
  status = 403,
) => {
  if (!defineAbility(actor).can(action, resource)) throw new HttpError(status, message);
};

export const ownedSubject = <T extends 'Message' | 'Post' | 'Session' | 'ScheduledMessage'>(
  type: T,
  fields: Facts,
) => subject(type, fields);

// Keep authorization predicates separate from caller filters so a caller cannot overwrite them.
export const memberScope = (userId: EntityId) => ({ 'participants.userId': userId });
export const ownerScope = (field: 'senderId' | 'authorId' | 'userId', userId: EntityId) => ({
  [field]: userId,
});

export const systemPermissions = (actor: Actor) => ({
  reviewReports: defineAbility(actor).can('reviewReports', 'Report'),
});
