import { z } from 'zod';
import mongoose from 'mongoose';

export const objectIdSchema = z
  .string()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), {
    message: 'Invalid ID format',
  })
  .transform((val) => val.toLowerCase());

export const uuidV4Schema = z.uuidv4().transform((id) => id.toLowerCase());

export const getSortedIds = (id1: string, id2: string): [string, string] =>
  id1 > id2 ? [id2, id1] : [id1, id2];
