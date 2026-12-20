import * as authService from '#app/services/auth.service';
import { signUpSchema, signInSchema } from '#app/validations/auth.validation';
import { getCookieOptions } from '#app/utils/index';

export const signUp = async (req, res) => {
  const validatedData = signUpSchema.parse(req.body);

  await authService.signUpService(validatedData);

  res.sendStatus(204);
};

export const signIn = async (req, res) => {
  const validatedData = signInSchema.parse(req.body);

  const { user, accessToken, refreshToken, REFRESH_TOKEN_TTL } = await authService.signInService(
    validatedData.username,
    validatedData.password,
  );
  await authService.signOutService(req.cookies?.refreshToken);

  res.cookie('refreshToken', refreshToken, {
    ...getCookieOptions(),
    maxAge: REFRESH_TOKEN_TTL,
  });

  res.status(200).json({
    message: `User ${user.displayName} signed in successfully`,
    accessToken,
  });
};

export const signOut = async (req, res) => {
  const token = req.cookies?.refreshToken;
  await authService.signOutService(token);

  res.clearCookie('refreshToken', getCookieOptions());
  res.sendStatus(204);
};

export const refreshToken = async (req, res) => {
  const token = req.cookies?.refreshToken;
  const accessToken = await authService.refreshTokenService(token);

  res.status(200).json({ accessToken });
};
