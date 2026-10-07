# 39. Third-Party Integration Sync Hub

A JS/React/TypeScript/Node learning app about integrating with external providers: connections, OAuth token boundaries, sync runs with cursors, webhook ingestion, retries, external ID mappings, and conflicts.

This repo is one app from the `newcodex3` learning monorepo (`apps/39-third-party-integration-sync-hub`). Its sibling `newcodex3-39-third-party-integration-sync-hub-net` implements the same API in ASP.NET Core.

## What is inside

| Path | What it is | Status |
| --- | --- | --- |
| `server/src/index.ts` | The whole Express API in 42 lines: list connections and runs, queue a manual sync, accept webhooks, record conflicts | Runs. In-memory |
| `server/prisma/schema.prisma` | `IntegrationConnection` (with token cipher fields), `ExternalMapping` (unique per connection + resource + external ID), `SyncRun` (status, cursor, logs), `Conflict` | Design only |
| `server/prisma/seed.ts` | A constant listing provider names | Writes nothing |
| `client/src/App.tsx` | Operations dashboard mock | Hardcoded; does not call the API |
| `docs/upskill.md` | Code trace, webhook and sync concepts, and exercises that build HMAC verification, dedupe, jittered backoff, and a cursor crash test | Start here |

## Known behaviour worth knowing first

These were verified by running the server:

- `POST /webhooks/:provider` checks only the JSON shape. There is no signature verification and no dedupe (the same `eventId` is accepted every time), and the payload is discarded after the 202.
- A malformed webhook returns 500, which most providers treat as "retry later".
- Manual syncs are queued for unknown connections and for connections marked `reauth_required`, and no worker ever runs them.

What works: fast 202 acknowledgements, and a sync-run model (status, cursor, logs) that is the right shape for operators.

## Running it

The app needs the parent monorepo (the `tsconfig.json` files extend `../../../tsconfig.base.json`). Inferred and not run:

```bash
npm install
npm run dev -w @learning/third-party-integration-sync-hub-server   # API on port 4039
npm run dev -w @learning/third-party-integration-sync-hub-client   # Vite UI
```

See [docs/upskill.md](docs/upskill.md).
