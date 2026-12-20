import type { HydratedDocument, InferSchemaType, Types } from 'mongoose';
import type Conversation from '#app/modules/conversations/conversation.model';
import type Message from '#app/modules/messages/message.model';
import type User from '#app/modules/users/user.model';
import type VoiceCall from '#app/modules/voice/voice-call.model';
import type AttachmentUpload from '#app/modules/attachments/attachment-upload.model';

export type EntityId = string | Types.ObjectId;
export type WithId<T> = T & { _id: Types.ObjectId };
export type ConversationRecord = WithId<InferSchemaType<typeof Conversation.schema>>;
export type MessageRecord = WithId<InferSchemaType<typeof Message.schema>>;
export type VoiceCallRecord = WithId<InferSchemaType<typeof VoiceCall.schema>>;
export type AttachmentUploadRecord = WithId<InferSchemaType<typeof AttachmentUpload.schema>>;
export type MessageDocument = HydratedDocument<InferSchemaType<typeof Message.schema>>;
export type ConversationDocument = HydratedDocument<InferSchemaType<typeof Conversation.schema>>;
export type AuthenticatedUser = Omit<WithId<InferSchemaType<typeof User.schema>>, 'hashedPassword'>;
export type PublicUser = Pick<AuthenticatedUser, '_id'> &
  Partial<Pick<AuthenticatedUser, 'displayName' | 'avatarUrl' | 'username'>>;
export type LeanConversation = Omit<ConversationRecord, 'unreadCounts'> & {
  unreadCounts?: Record<string, number> | null;
};
