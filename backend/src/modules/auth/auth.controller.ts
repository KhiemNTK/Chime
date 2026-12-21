import type { Request, Response } from 'express';
import * as authService from '#app/modules/auth/auth.service';
import {
  sessionParamsSchema,
  sessionQuerySchema,
  signUpSchema,
  signInSchema,
} from '#app/modules/auth/dto/auth.dto';
import { getCookieOptions } from '#app/modules/auth/auth-cookie';
import { authenticatedSessionId, authenticatedUser } from '#app/modules/auth/auth.middleware';
import { deleteOtherSession, listSessions } from '#app/modules/auth/session.service';
import { disconnectSession } from '#app/socket/index';

const signOutBrowser = async (refreshToken: unknown) => {
  const sessionId = await authService.signOutService(refreshToken);
  if (sessionId) disconnectSession(sessionId);
};

export const signUp = async (req: Request, res: Response) => {
  const validatedData = signUpSchema.parse(req.body);

  await authService.signUpService(validatedData);

  res.sendStatus(204);
};

export const signIn = async (req: Request, res: Response) => {
  const validatedData = signInSchema.parse(req.body);

  const { user, accessToken, refreshToken, REFRESH_TOKEN_TTL } = await authService.signInService(
    validatedData.username,
    validatedData.password,
    req.get('User-Agent'),
  );
  await signOutBrowser(req.cookies?.refreshToken);

  res.cookie('refreshToken', refreshToken, {
    ...getCookieOptions(),
    maxAge: REFRESH_TOKEN_TTL,
  });

  res
    .set('Cache-Control', 'no-store')
    .status(200)
    .json({
      message: `User ${user.displayName} signed in successfully`,
      accessToken,
    });
};

export const signOut = async (req: Request, res: Response) => {
  const token = req.cookies?.refreshToken;
  await signOutBrowser(token);

  res.clearCookie('refreshToken', getCookieOptions());
  res.sendStatus(204);
};

export const refreshToken = async (req: Request, res: Response) => {
  const token = req.cookies?.refreshToken;
  const accessToken = await authService.refreshTokenService(token);

  res.set('Cache-Control', 'no-store').status(200).json({ accessToken });
};

export const getSessions = async (req: Request, res: Response) => {
  const { before } = sessionQuerySchema.parse(req.query);
  const page = await listSessions(authenticatedUser(req)._id, authenticatedSessionId(req), before);
  res.set('Cache-Control', 'no-store').json(page);
};

export const revokeSession = async (req: Request, res: Response) => {
  const { sessionId } = sessionParamsSchema.parse(req.params);
  const deleted = await deleteOtherSession(
    authenticatedUser(req)._id,
    authenticatedSessionId(req),
    sessionId,
  );
  if (deleted) disconnectSession(deleted);
  res.sendStatus(204);
};
