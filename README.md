# Chime

Chime is a messaging app with an Express/TypeScript backend and a React/Vite frontend. Use Node.js 22 or later, npm, and a MongoDB replica set or compatible cluster for transactions and Change Streams.

## Start development

Run commands from the repository root. Keep the backend and frontend environment files in their respective package directories. These targets use the existing package configuration and do not create credentials or start a database.

```powershell
make install
make dev
```

`make dev` starts the backend TypeScript watcher and Vite together, with labeled logs. Press Ctrl+C in that terminal to stop the development process group. If either top-level command exits, the runner stops the other command. Nodemon can stay alive waiting for edits after an application crash, which is its existing watcher behavior.

The default Vite development URL is `http://localhost:5173`. Backend listening port, client origin and database connection follow its environment configuration. Make sure frontend API/socket URLs and backend client origin agree. The startup command launches watchers; it does not prove database readiness. Backend health checks are documented in [backend/README.md](backend/README.md).

```powershell
make help       # List targets
make backend    # Backend only
make frontend   # Frontend only
make build      # Build both packages
make check      # Type-check both and lint frontend
make test       # Backend tests
make test-ui    # Timeline browser tests
make benchmark  # Timeline performance samples
```

`make start` is an alias for development startup, not a production server command. `make install` uses `npm ci`, so it reinstalls dependencies from the lockfiles and runs their normal lifecycle scripts, including the existing root Husky setup. It is not required on every startup.

On a machine without GNU Make, use the equivalent commands below. The root `npm ci` installs the shared development runner.

```powershell
npm ci
npm --prefix backend ci
npm --prefix frontend ci
npm run dev
```

Backend integration tests need `CHIME_TEST_MONGO_PORT` pointing at an isolated test replica set. Browser tests need a Playwright browser, or the Chrome option described in [frontend/README.md](frontend/README.md). Inspect skipped tests when validating a run.

## Containerization direction

Docker is useful for reproducible setup, deployment artifacts and a one-command demo. A suitable next step for Chime is separate services for the backend, a static frontend server and a local MongoDB replica set, coordinated by Compose. Production can use a managed MongoDB cluster and host frontend static assets on a CDN instead.

Use a multi-stage backend image to compile TypeScript and keep build tools out of the runtime stage. A frontend image would build static assets and serve them through a static web server, rather than run the Vite development server. Deployment also needs WebSocket forwarding, health checks, persistent database storage and environment/secret injection outside the image. See [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/).

Containers add image builds, storage and runtime resource overhead. On Windows, Docker Desktop and bind-mount file watching need attention. Keeping frontend/backend dev processes on the host remains a practical option, with containers used for dependencies or deployment.

This repository does not yet include Dockerfiles or a Compose stack. `make dev` starts local Node processes and does not require Docker Desktop to be running.
