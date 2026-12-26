import { z } from 'zod';
import { objectIdSchema } from '#app/shared/identifiers';
import { pageSize } from '#app/shared/pagination';

export const getMessagesQuerySchema = z
  .object({
    limit: pageSize(50),
    cursor: objectIdSchema.optional(),
    direction: z.enum(['older', 'newer']).default('older'),
  })
  .refine(({ direction, cursor }) => direction !== 'newer' || !!cursor, {
    path: ['cursor'],
    message: 'A cursor is required when loading newer messages',
  });

const searchPhrase = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((value) => /[\p{L}\p{N}]/u.test(value), {
    message: 'Enter a word or phrase to search',
  });

export const searchMessagesQuerySchema = z.object({
  q: searchPhrase,
  cursor: objectIdSchema.optional(),
});

export type MessageSearchQuery = z.output<typeof searchMessagesQuerySchema>;

const searchInstant = z.iso.datetime().transform((value) => new Date(value));
const groupSearchCursor = z
  .string()
  .max(64)
  .transform((value) => value.split('~'))
  .pipe(z.tuple([searchInstant, objectIdSchema]));

export const searchGroupMessagesQuerySchema = z
  .object({
    q: searchPhrase,
    cursor: groupSearchCursor.optional(),
    senderId: objectIdSchema.optional(),
    from: searchInstant.optional(),
    until: searchInstant.optional(),
    hasAttachment: z.literal('true').optional(),
  })
  .refine(({ from, until }) => !from || !until || from < until, {
    path: ['until'],
    message: 'The end date must be after the start date',
  });

export type GroupMessageSearchQuery = z.output<typeof searchGroupMessagesQuerySchema>;

export type GroupMessageSearchHit = {
  id: string;
  conversationId: string;
  channelName: string;
  isGeneral: boolean;
  senderName: string | null;
  createdAt: Date;
  preview: string;
};

export type GroupMessageSearchPage = {
  items: GroupMessageSearchHit[];
  nextCursor: string | null;
  conversationIds: string[];
};
