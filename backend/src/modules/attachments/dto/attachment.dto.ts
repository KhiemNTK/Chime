import { z } from 'zod';
import { uuidV4Schema } from '#app/shared/identifiers';

export const attachmentUploadSchema = z.object({
  clientMessageId: uuidV4Schema,
  name: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .refine((name) => name.isWellFormed() && !/[/\\\p{Cc}]/u.test(name), 'Invalid file name'),
  size: z
    .number()
    .int()
    .min(1)
    .max(10 * 1024 * 1024),
  checksum: z.string().regex(/^[A-Za-z0-9+/]{43}=$/u, 'Invalid SHA-256 checksum'),
});

export type AttachmentUploadInput = z.output<typeof attachmentUploadSchema>;
