import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { HttpError } from '#app/shared/http-error';

export const globalErrorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) => {
  // Handle Zod Error
  if (err instanceof ZodError) {
    const errorMessage = err.issues[0]?.message || 'Invalid input data';
    return res.status(400).json({ message: errorMessage });
  }

  // Handle HttpError
  if (err instanceof HttpError) {
    return res.status(err.status).json({ message: err.message });
  }

  // Handle other errors
  console.error('Server Error:', err);
  return res.status(500).json({ message: 'Internal server error' });
};
