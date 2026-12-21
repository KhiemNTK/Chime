import type { AuthenticatedUser } from '#app/types/database';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      authSessionId?: string;
    }
  }
}
