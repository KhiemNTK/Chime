import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { Types } from 'mongoose';
import type { Request, Response as ExpressResponse } from 'express';

export type FixtureUser = { _id: Types.ObjectId };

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
