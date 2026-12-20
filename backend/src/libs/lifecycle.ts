import type { Application } from 'express';
import type { Server } from 'socket.io';

export const configureLifecycle = ({
  app,
  io,
  checkDatabase,
  closeDatabase,
  timeoutMs = 10_000,
}: {
  app: Application;
  io: { use: Server['use']; close: () => Promise<unknown> };
  checkDatabase: () => Promise<unknown>;
  closeDatabase: () => Promise<unknown>;
  timeoutMs?: number;
}) => {
  let state = 'starting';
  let shutdownPromise: Promise<void> | undefined;

  app.get('/health/live', (req, res) => res.status(200).json({ status: 'ok' }));
  app.get('/health/ready', async (req, res) => {
    if (state === 'ready') {
      try {
        await checkDatabase();
        if (state === 'ready') return res.status(200).json({ status: 'ready' });
      } catch {
        // Keep dependency errors out of the response.
      }
    }
    return res.status(503).json({ status: 'not ready' });
  });

  app.use((req, res, next) => {
    if (state === 'stopping') {
      return res
        .set('Connection', 'close')
        .status(503)
        .json({ message: 'Server is shutting down' });
    }
    next();
  });
  io.use((socket, next) => {
    if (state === 'stopping') return next(new Error('Server is shutting down'));
    next();
  });

  return {
    get stopping() {
      return state === 'stopping';
    },
    markReady() {
      if (state !== 'stopping') state = 'ready';
    },
    shutdown() {
      if (shutdownPromise) return shutdownPromise;
      state = 'stopping';

      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Graceful shutdown timed out')), timeoutMs);
      });
      const drain = async () => {
        // Socket.IO closes its attached HTTP listener and waits for in-flight requests.
        try {
          await io.close();
        } finally {
          await closeDatabase();
        }
      };
      shutdownPromise = Promise.race([drain(), timeout]).finally(() => clearTimeout(timer));
      return shutdownPromise;
    },
  };
};
