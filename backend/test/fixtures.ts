import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { Types } from 'mongoose';
import type { Request, Response as ExpressResponse } from 'express';
import Session from '#app/modules/auth/session.model';
import { hashRefreshToken } from '#app/modules/auth/session.service';

export type FixtureUser = { _id: Types.ObjectId };

export const createFixtureSession = (
  userId: Types.ObjectId,
  refreshToken = randomBytes(64).toString('hex'),
) =>
  Session.create({
    userId,
    refreshToken: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + 600_000),
  });

export const createFixtureSessionIds = async (userIds: Types.ObjectId[]) => {
  const sessions = await Promise.all(userIds.map((id) => createFixtureSession(id)));
  const ids = new Map(sessions.map(({ userId, _id }) => [String(userId), String(_id)]));
  return (userId: Types.ObjectId) => requireValue(ids.get(String(userId)));
};

export const fixtureOrigin = (server: Server) => {
  const address = server.address();
  assert.ok(address && typeof address !== 'string', 'Fixture must bind a TCP port');
  return `http://127.0.0.1:${address.port}`;
};

export const requireValue = <T>(value: T): NonNullable<T> => {
  assert.ok(value != null, 'Expected a fixture value');
  return value;
};

// Assertions in each test verify the public response; this adapter keeps JSON at a single boundary.
export const fixtureJson = async <T>(response: Response) => (await response.json()) as T;

type RequestInput = { user: FixtureUser; body: unknown; params?: Record<string, string> };

export const fixtureRequest = (input: RequestInput): Request => input as Request;

export async function invokeHandler<T>(
  handler: (request: Request, response: ExpressResponse) => unknown,
  input: RequestInput,
) {
  let status = 200;
  let body: T | undefined;
  const response = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: T) {
      body = payload;
      return this;
    },
  };
  await handler(fixtureRequest(input), response as unknown as ExpressResponse);
  return { status, body: requireValue(body) };
}
