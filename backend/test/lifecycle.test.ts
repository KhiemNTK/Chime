import { fixtureOrigin } from './fixtures.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { Server } from 'socket.io';
import { configureLifecycle } from '#app/libs/lifecycle';

test('liveness, MongoDB readiness, and HTTP drain before database close', async (t) => {
  const app = express();
  const server = createServer(app);
  const io = new Server(server);
  let databaseHealthy = true;
  let databaseClosed = false;
  const lifecycle = configureLifecycle({
    app,
    io,
    checkDatabase: async () => {
      if (!databaseHealthy) throw new Error('Fixture database is down');
    },
    closeDatabase: async () => {
      databaseClosed = true;
    },
  });
  const started = Promise.withResolvers<void>();
  const work = Promise.withResolvers<void>();
  app.get('/work', async (req, res) => {
    started.resolve();
    await work.promise;
    assert.equal(databaseClosed, false);
    res.sendStatus(204);
  });
  t.after(async () => {
    work.resolve();
    await lifecycle.shutdown();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = fixtureOrigin(server);
  const status = async (path: string) => {
    const response = await fetch(origin + path);
    await response.arrayBuffer();
    return response.status;
  };

  assert.equal(await status('/health/live'), 200);
  assert.equal(await status('/health/ready'), 503);
  lifecycle.markReady();
  assert.equal(await status('/health/ready'), 200);
  databaseHealthy = false;
  assert.equal(await status('/health/ready'), 503);
  assert.equal(await status('/health/live'), 200);

  const request = status('/work');
  await started.promise;
  const draining = lifecycle.shutdown();
  assert.equal(lifecycle.stopping, true);
  assert.equal(lifecycle.shutdown(), draining);
  assert.equal(databaseClosed, false);
  work.resolve();
  assert.equal(await request, 204);
  await draining;
  assert.equal(databaseClosed, true);
});
