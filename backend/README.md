# Chime backend

- Run `npm ci` and `npm start` from `backend`. MongoDB must support transactions. Use a replica set or a sharded cluster.
- Point liveness checks at `GET /health/live` and readiness checks at `GET /health/ready`. The ready endpoint checks the database with a bounded timeout. Allow at least 10 seconds for shutdown after `SIGTERM`.
- Deploy the frontend and backend together for conversation pagination and presence updates. Run one backend replica. Socket.IO rooms, presence and auth rate limits use per-process memory.
- Run `npm test` for local tests. Set `CHIME_TEST_MONGO_PORT` to the port of a local MongoDB replica set to include transaction and pagination tests. CI starts an isolated replica set automatically.
