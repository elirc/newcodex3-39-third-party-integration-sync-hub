# Third-Party Integration Sync Hub Upskill Lab

This guide turns the sync hub into a training lab for OAuth connections, provider adapters, webhook ingestion, polling, sync cursors, retry/backoff, logs, external mappings, and conflict resolution.

## Fast Track

| Goal | Command | Status |
| --- | --- | --- |
| Install | `npm install` from repo root | Inferred, not run |
| Run API | `npm run dev -w @learning/third-party-integration-sync-hub-server` | Inferred, not run |
| Run UI | `npm run dev -w @learning/third-party-integration-sync-hub-client` | Inferred, not run |
| Seed | `npm run seed -w @learning/third-party-integration-sync-hub-server` | Inferred, not run |

First files to open:

1. [schema.prisma](../server/prisma/schema.prisma) - connections, mappings, sync runs, conflicts.
2. [index.ts](../server/src/index.ts) - manual sync, webhook ingestion, conflict creation.
3. [App.tsx](../client/src/App.tsx) - integration operations dashboard.

## Key Flows

### Flow: Queue Manual Sync

| Step | Owner | File | What happens | Risk |
| --- | --- | --- | --- | --- |
| Choose connection | UI/API | [App.tsx](../client/src/App.tsx), [index.ts](../server/src/index.ts) | Operator queues sync | Needs permission control |
| Create run | API | [index.ts](../server/src/index.ts) | Adds queued run | Should be persistent job |
| Process cursor | Worker | Future | Reads provider changes | Cursor bugs cause skipped data |

### Flow: Ingest Webhook

| Step | Owner | File | What happens | Risk |
| --- | --- | --- | --- | --- |
| Receive event | Public API | [index.ts](../server/src/index.ts) | Accepts provider payload | Signature verification missing |
| Idempotency | API | [index.ts](../server/src/index.ts) | Returns event id key | Needs durable dedupe |
| Queue sync | Future worker | N/A | Processes event asynchronously | Provider retries require 2xx fast |

## Stack Mastery

**OAuth token storage:** [schema.prisma](../server/prisma/schema.prisma) stores cipher fields. Real systems encrypt provider tokens.

**External mappings:** Mappings connect your local IDs to provider IDs and prevent duplicate sync records.

**Retry/backoff:** Providers return 429/500/timeouts. Sync systems must retry without creating duplicates.

**Conflict resolution:** If local and external data change independently, preserve both and ask for a resolution rule.

## Pattern Cards

### Pattern: Provider Adapter

**Problem:** Every provider has different pagination, auth, and fields.
**Real example:** provider field in [schema.prisma](../server/prisma/schema.prisma).
**Failure modes:** provider-specific logic scattered across app.

### Pattern: Durable Webhook Idempotency

**Problem:** Providers retry webhooks.
**Real example:** `/webhooks/:provider` in [index.ts](../server/src/index.ts).
**Failure modes:** duplicate records or duplicate side effects.

### Pattern: Sync Run Log

**Problem:** Operators need to debug sync failures.
**Real example:** `SyncRun.logs` in [schema.prisma](../server/prisma/schema.prisma).
**Failure modes:** “sync failed” with no provider response details.

## Code Reading Gym

1. Annotate [index.ts](../server/src/index.ts): where webhook idempotency should be persisted.
2. Annotate [schema.prisma](../server/prisma/schema.prisma): connection, mapping, run, conflict relationships.
3. Annotate [App.tsx](../client/src/App.tsx): what an operator needs to repair a failed sync.

Fake-code contrast:

```ts
// Illustrative fake code: not from this repo.
await syncEverythingEveryMinute();
```

Better shape: use cursors, provider-specific rate limits, idempotency, and retryable jobs.

## Quality Engineering

Testing recipes:

- Duplicate webhook event is ignored.
- 429 response schedules retry with backoff.
- External mapping prevents duplicate local record.
- Conflict stores both versions.
- Reauth-required connection stops sync and alerts owner.

Debug scenarios:

1. Missing external records: inspect cursor checkpoint.
2. Duplicate records: inspect mapping uniqueness.
3. Sync stuck: inspect run status, retry count, provider errors.

Security checklist:

- Verify webhook signatures.
- Encrypt OAuth tokens.
- Scope provider permissions minimally.
- Redact tokens from logs.
- Rate-limit public webhook endpoints.

## Contribution Practice

Good first tickets: add sync run detail view, add connection status filter, add conflict list.

Mid-level tickets: add webhook signature verification, add retry worker, add provider adapter interface.

Senior projects: design sync consistency model, design conflict resolution rules, design provider migration/backfill.

## Interview Prep From This App

System design: Design Zapier-lite sync operations. Mid-level focus: OAuth, webhooks, retries, idempotency, mappings, conflicts.

Code review: Block webhook handlers that perform heavy synchronous work or skip signature verification.

## Risk Register

| Risk | Evidence | Impact | Confidence | Suggested fix |
| --- | --- | --- | --- | --- |
| Webhook signature missing | [index.ts](../server/src/index.ts) | Spoofed events | High | Provider signature verifier |
| Dedupe not durable | [index.ts](../server/src/index.ts) | Duplicate side effects | High | WebhookEvent table |
| Tokens are schema-only | [schema.prisma](../server/prisma/schema.prisma) | Token security incomplete | Medium | Encryption service |

## Verification Notes

Created on 2026-07-05. No installs, builds, database migrations, external providers, webhooks, or tests were run.
