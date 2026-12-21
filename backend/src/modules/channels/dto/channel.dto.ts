import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';
import { MAX_GROUP_PARTICIPANTS } from '#app/modules/conversations/dto/conversation.dto';

const channelName = z
  .string()
  .max(160)
  .transform((name) => name.trim().normalize('NFKC').replace(/ +/g, ' '))
  .pipe(
    z
      .string()
      .min(1)
      .max(40)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*$/u)
      .refine((name) => name.toLowerCase() !== 'general', 'General is reserved'),
  );
const memberIds = z.array(objectIdSchema).max(MAX_GROUP_PARTICIPANTS);

export const createChannelSchema = z.discriminatedUnion('visibility', [
  z.object({ visibility: z.literal('group'), name: channelName }),
  z.object({ visibility: z.literal('private'), name: channelName, memberIds }),
]);

export const updateChannelSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: channelName }),
  z.object({ action: z.literal('set-members'), memberIds }),
]);

export type CreateChannelInput = z.output<typeof createChannelSchema>;
export type UpdateChannelInput = z.output<typeof updateChannelSchema>;
export type ChannelVisibility = CreateChannelInput['visibility'];
export type ChannelSummary = {
  id: string;
  name: string;
  visibility: ChannelVisibility;
  unreadCount: number;
  messageSequence: number;
  memberIds?: string[];
};
