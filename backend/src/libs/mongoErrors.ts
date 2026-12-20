type DuplicateKeyError = { code: 11000; keyPattern?: Record<string, unknown> };

export const isDuplicateKey = (error: unknown): error is DuplicateKeyError =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
