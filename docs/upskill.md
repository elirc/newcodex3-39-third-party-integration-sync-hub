# Third-Party Integration Sync Hub Upskill Lab

This guide turns the sync hub into a training lab for integrating with unreliable external systems: provider connections, webhook ingestion, signature verification, idempotency, sync runs with cursors, retry/backoff, external ID mappings, and conflicts. The whole backend is [server/src/index.ts](../server/src/index.ts), 42 lines long. This guide traces it, shows what each route really does, and builds the missing machinery as exercises you can test with plain Node.

How to read it:

- **Code beats prose.** Line numbers refer to the committed files.
- **Verified versus inferred.** HTTP behaviour quoted here comes from running the server (see [Verification Notes](#verification-notes)). Install and dev commands are inferred and were not run.

## 1. What Is Actually Here

| Capability | In running code? | Where |
| --- | --- | --- |
| List connections | Yes, two hardcoded (HubSpot connected, Stripe `reauth_required`) | [index.ts:11-14, 22](../server/src/index.ts) |
| OAuth connect flow / token storage | **No.** Connections have no tokens; the cipher fields are schema-only | [schema.prisma:21-22](../server/prisma/schema.prisma) |
| List sync runs | Yes | index.ts:23 |
| Queue a manual sync | Records a `QUEUED` run. **No connection check, no status check, no worker** | [index.ts:25-29](../server/src/index.ts) |
| Webhook ingestion | Validates the shape and returns 202. **No signature check, no dedupe, nothing stored, nothing processed** | [index.ts:31-34](../server/src/index.ts) |
| Record a conflict | Yes, create-only | [index.ts:36-40](../server/src/index.ts) |
| List or resolve conflicts | **No routes** (`GET /api/conflicts` returns 404) | none |
| External ID mappings | **No.** Model only, with the right unique key | [schema.prisma:28-37](../server/prisma/schema.prisma) |
| Retry/backoff | **No.** The "429 ... retry scheduled" text is a seed log string | index.ts:17 |
| UI calling the API | **No.** Hardcoded, including a Salesforce connection the API does not have | [App.tsx:1-5](../client/src/App.tsx) |

The earlier guide said the webhook route "returns event id key" for idempotency, and listed "dedupe not durable" as a risk. The reality is stronger: there is **no dedupe at all**, durable or not. The route echoes the event ID back and forgets it.

## 2. Fast Track

| Goal | Command | Status |
| --- | --- | --- |
| Install | `npm install` from the parent monorepo root | Inferred, not run |
| Run API | `npm run dev -w @learning/third-party-integration-sync-hub-server` (port 4039 or `$PORT`) | Inferred |
| Run UI | `npm run dev -w @learning/third-party-integration-sync-hub-client` | Inferred |
| Seed | `npm run seed -w ...-server` | Inferred. [seed.ts](../server/prisma/seed.ts) exports a constant and writes nothing |

Both `tsconfig.json` files extend `../../../tsconfig.base.json`, which exists only in the parent `newcodex3` monorepo. The server's `package.json` lists an unused `@learning/shared`.

## 3. Complete Backend Trace

### 3.1 State (lines 11-19)

- `conn-1` HubSpot (`connected`) and `conn-2` Stripe (`reauth_required`).
- `run-1` SUCCEEDED with cursor `cur-20`, and `run-2` FAILED with cursor `evt-4` and a 429 log line.
- `conflicts: unknown[]`.

The seed is a good snapshot of what operators see: one healthy connection and one that needs a human to re-authorize.

### 3.2 `POST /api/connections/:connectionId/sync` (lines 25-29)

```ts
const run = { id: `run-${runs.length + 1}`, connectionId: req.params.connectionId, status: "QUEUED", cursor: null, logs: ["manual sync queued"] };
```

- **No connection lookup.** `conn-404` was queued as `run-3` (verified).
- **No status check.** `conn-2` is `reauth_required`, but a sync was queued anyway, twice in a row (`run-4` and `run-5`, verified). The original testing recipe "reauth-required connection stops sync and alerts owner" is not implemented. A worker would burn retries against a provider that will reject every call.
- **No de-duplication of queued runs.** Clicking twice gives two queued runs for the same connection.
- **`cursor: null`.** A new run does not start from the last successful run's cursor (`cur-20` for `conn-1`). Once a worker exists, that means re-reading everything, or skipping data if a "start from now" default is chosen.
- `202 Accepted` is the right status for queued work; nothing ever consumes the queue.

### 3.3 `POST /webhooks/:provider` (lines 31-34)

```ts
const input = z.object({ eventId: z.string(), resource: z.string(), externalId: z.string(), payload: z.record(z.unknown()) }).parse(req.body);
res.status(202).json({ accepted: true, provider: req.params.provider, idempotencyKey: input.eventId });
```

Line by line, this is a list of what a webhook endpoint must do and does not:

1. **No signature verification.** Anyone can post events. A request with a garbage `x-hub-signature` header to `/webhooks/not-a-provider` was accepted (verified). There is no allow-list of provider names either.
2. **No raw body.** `express.json()` (line 9) has already parsed and discarded the original bytes. Provider signatures are computed over the **exact raw body**, and re-serialising the parsed object does not reproduce it (whitespace, key order). The E3 reference test shows a pretty-printed copy failing verification. Signature checking therefore needs a structural change first: `express.raw({ type: "application/json" })` on this route, or the `verify` callback of `express.json`.
3. **No dedupe.** Posting `evt-1` twice returned `202 accepted` both times (verified). Providers retry deliveries routinely, for example when your 2xx response was slow or lost, so duplicates are normal, not exceptional.
4. **Nothing stored or processed.** The payload is validated and dropped. "Accepted" is not true in any useful sense.
5. **Malformed events return 500.** A missing `payload` produced a 500 HTML `ZodError` (verified). Most providers treat 5xx as "try again", so a permanently malformed event would be retried for days. A 4xx (or a 2xx plus a dead-letter record) tells the provider to stop.
6. **Fast 2xx is right.** Answering immediately with 202 and doing the work later is the correct shape. It just needs a durable inbox first (E4).

### 3.4 `POST /api/conflicts` (lines 36-40)

The zod schema is inline inside the object literal. `id` comes first and the parsed fields are spread after it; zod strips unknown keys, so a client cannot override `id`. The conflict is stored and returned with 201. There is no route to list or resolve conflicts, no `resolvedAt`, no link to a connection, and no check that the conflict is real. The original guidance ("preserve both versions and ask for a resolution rule") is something the *payload* can carry, as in the probe's `{local, external}`, but nothing enforces or uses it.

## 4. Concept Chapters

### 4.1 Webhooks: verify, dedupe, store, acknowledge, process

```text
receive raw bytes -> verify signature + timestamp -> dedupe (provider, eventId)
   -> store in an inbox table -> 2xx quickly -> worker processes inbox -> mark done
```

| Step | Why | Here |
| --- | --- | --- |
| Raw bytes | The signature covers exact bytes | parsed away (line 9) |
| Verify HMAC + timestamp | Authenticity; replay window | none |
| Dedupe on `(provider, eventId)` | Providers retry | none |
| Durable inbox | Survive crashes after 2xx | none |
| Fast 2xx | Avoid provider timeouts and retries | yes (202) |
| Async processing | Slow work off the request path | none |

The E3 reference verifier checks a `t=<unix>,v1=<hex>` header (a common provider pattern), computes `HMAC-SHA256(secret, "<t>.<raw>")`, compares with `crypto.timingSafeEqual`, and rejects timestamps more than 300 seconds old. Its tests cover a tampered body, a re-serialised body, a stale timestamp, and a malformed header.

### 4.2 Idempotency at three layers

1. **Webhook layer:** `(provider, eventId)` seen-set, which the .NET twin has in memory and this app lacks.
2. **Record layer:** `ExternalMapping` is unique on `(connectionId, resource, externalId)` (schema.prisma:36). Processing the same contact twice upserts one local record instead of creating two.
3. **Run layer:** do not queue a second run for a connection that already has one queued or running.

Layer 2 is the safety net when layer 1 fails (for example, when a provider re-sends an event with a *new* event ID).

### 4.3 Cursors and checkpoints

A polling sync asks the provider "what changed since cursor X?", writes the changes, then saves the new cursor. If the process crashes **after writing but before saving the cursor**, the next run re-reads that page. That is safe *only if* writes are idempotent (layer 2). The E6 reference simulates exactly that crash and shows that with mapping upserts the result is still three local records, not five. The opposite order (save the cursor, then write) risks **skipping** data on a crash, which is worse because nothing will ever re-send it.

### 4.4 Retries and backoff

Providers return 429 (rate limited), 5xx, and timeouts. Retry with exponential backoff and **jitter** so that many workers do not retry in lockstep. "Full jitter" picks a random delay between 0 and `min(cap, base * 2^attempt)`. Honour a `Retry-After` header when the provider sends one. After N attempts, move the job to a dead-letter state an operator can see. The E5 reference computes the bounds: with base 1 s and cap 60 s, attempts 0, 1, 2, 3, and 10 cap at about 1, 2, 4, 8, and 60 seconds.

### 4.5 Token storage

The schema's `accessTokenCipher` / `refreshTokenCipher` naming says "encrypt at rest" (envelope encryption with a key kept outside the database). Unlike login refresh tokens, provider tokens must be *decryptable*, because you send them to the provider, so hashing is not an option. Never log them, and redact them from sync-run logs. None of this exists at runtime; it is a design target.

### 4.6 Schema versus runtime drift

| Concept | schema.prisma | index.ts |
| --- | --- | --- |
| Connection `status` | absent (no field) | present (`connected`, `reauth_required`) |
| Token ciphers | required | absent |
| `ExternalMapping` + unique key | yes | absent |
| `SyncRun.createdAt` | yes | absent |
| `Conflict.resolvedAt` | yes | absent |
| Webhook inbox / event table | **absent from both** | absent |

Note the last row: the schema has no table for webhook events, so even the design does not yet give durable dedupe a home.

## 5. Feature Traces

### Flow: Queue Manual Sync

| Step | Owner | File:line | What happens | Risk |
| --- | --- | --- | --- | --- |
| Choose connection | UI/API | index.ts:25 | ID from the URL | No lookup; no permission check |
| Guard status | none | n/a | Not checked | Syncing a `reauth_required` connection |
| Create run | memory | index.ts:26-27 | `QUEUED`, `cursor: null` | Duplicates; cursor not carried forward |
| Process | none | n/a | No worker | Stays queued |

### Flow: Ingest Webhook

| Step | Owner | File:line | What happens | Risk |
| --- | --- | --- | --- | --- |
| Parse | Express | index.ts:9 | JSON parsed, raw bytes lost | Cannot verify signatures |
| Validate shape | zod | index.ts:32 | 4 fields | Missing fields give 500, so retries |
| Verify / dedupe / store | none | n/a | None | Spoofing, duplicates, data loss |
| Acknowledge | handler | index.ts:33 | 202 + echo | "Accepted" but discarded |

## 6. Pattern Cards

### Pattern: Provider Adapter

**Problem:** Every provider has different pagination, auth, rate limits, and fields.
**In this repo:** only the `provider` string on connections.
**Target shape:** an interface such as `listChanges(cursor) -> { items, nextCursor }`, `verifyWebhook(raw, headers)`, and `mapToLocal(item)`, with one implementation per provider.

### Pattern: Durable Webhook Idempotency

**Problem:** Providers retry webhooks.
**In this repo:** absent (verified duplicates). The .NET twin has an in-memory version.
**Failure modes:** duplicate side effects; dedupe lost on restart if it is held in memory.

### Pattern: Sync Run Log

**Problem:** Operators need to debug sync failures.
**In this repo:** `logs: string[]` on runs, seeded with useful examples ("429 from provider, retry scheduled").
**Failure modes:** "sync failed" with no provider status, request ID, or retry count; tokens leaking into log text.

## 7. Exercise Ladder

Each exercise has a **Goal** and a **Check**. Items marked *(plain node)* need only Node 22 and `node:crypto`. The reference solutions for E3, E4 (in-memory part), E5, and E6 passed with `node --test` (4 tests). The rest need the monorepo install.

**E1. Guard the sync route**
Goal: 404 for unknown connections, 409 for `reauth_required`, and 409 if a run for that connection is already `QUEUED` or `RUNNING`.
Check: `conn-404` returns 404, `conn-2` returns 409, and a double click on `conn-1` gives 202 then 409.

**E2. Carry the cursor forward**
Goal: new runs start from the latest `SUCCEEDED` run's cursor for that connection.
Check: a new `conn-1` run shows `cursor: "cur-20"`.

**E3. Verify webhook signatures** *(plain node, then wire it in)*
Goal: implement `verify(raw, header, nowSec)` for `t=<unix>,v1=<hex>` headers with a 300-second tolerance and `timingSafeEqual`. Then capture the raw body on the webhook route (`express.raw` or the `verify` option of `express.json`).
Check: the valid signature returns `ok`; a tampered body, a **re-serialised** body, a 301-second-old timestamp, and `"garbage"` return `bad_signature`, `bad_signature`, `stale`, and `malformed`. Over HTTP, an unsigned request returns 401.

**E4. Dedupe and inbox**
Goal: keep a `Set` of `provider:eventId` (plain node first), then an `inbox` array that stores accepted events with `receivedAt` and `status: "pending"`.
Check: `evt-1` twice gives `accepted` then `duplicate`, and the same event ID from another provider is accepted. Over HTTP, the duplicate returns 200 `{duplicate:true}` and the inbox has one row.

**E5. Backoff with full jitter** *(plain node)*
Goal: `backoffMs(attempt, base = 1000, cap = 60000, rnd = Math.random)`.
Check: with `rnd` returning 0.999999, attempts `[0,1,2,3,10]` give `[999,1999,3999,7999,59999]`; with `rnd` returning 0, the delay is 0.

**E6. Cursor + mapping crash test** *(plain node)*
Goal: simulate two provider pages, upsert each item through a `mappings` Map keyed by external ID, "crash" after writing page 1 but before advancing the cursor, then resume.
Check: three local records exist after the resume, not five. Then reverse the order (advance the cursor first, crash before writing) and show that `c1` and `c2` are never written.

**E7. A worker loop**
Goal: a `setInterval` worker claims one `QUEUED` run, calls a fake adapter that fails with 429 on the first attempt, retries with E5 backoff, writes log lines (provider status, attempt number), and finishes `SUCCEEDED` with a new cursor.
Check: the run's logs show the 429, the delay, and success. A run that fails five times ends `FAILED` with a dead-letter log line.

**E8. Return 4xx for permanently bad events**
Goal: shape errors on the webhook route become 400 JSON (with an error middleware), not 500.
Check: the missing-`payload` probe returns 400. Write one sentence on why this stops provider retry storms.

**E9. Conflicts you can work with**
Goal: add `GET /api/conflicts?unresolved=1` and `POST /api/conflicts/:id/resolve` with `{ choice: "local" | "external" }` that sets `resolvedAt`.
Check: resolving removes the conflict from the unresolved list. Resolving twice returns 409.

**E10. Redact secrets in logs**
Goal: a `log(run, message)` helper that masks anything matching common token shapes (for example `Bearer\s+\S+` and `sk_[A-Za-z0-9]+`) before appending.
Check: logging `"401 with Bearer abc.def"` stores `"401 with Bearer ***"`.

**E11. Wire the operations dashboard**
Goal: make [App.tsx](../client/src/App.tsx) list connections with their latest run and offer "Sync now", disabled for `reauth_required`.
Check: the hardcoded Salesforce row disappears, and the Stripe button is disabled **and** the API still refuses it (E1).

## 7a. Reproduce the Probes

From the monorepo, after `npm install`, start the API (port 4039) and send these requests in order. The table records what the verification run observed and what each row should become after E1-E4, E8, and E9.

| # | Request | Body / headers | Observed | Target |
| --- | --- | --- | --- | --- |
| 1 | `POST /api/connections/conn-404/sync` | none | 202, `run-3` queued | 404 |
| 2 | `POST /api/connections/conn-2/sync` | none | 202, `run-4` queued | 409 (`reauth_required`) |
| 3 | same again | none | 202, `run-5` queued | 409 |
| 4 | `POST /webhooks/HubSpot` | `evt-1`, contact `c-9`, payload | 202 `accepted` | 401 unsigned; 202 when signed |
| 5 | same again (signed, after E3) | | 202 `accepted` (duplicate) | 200 `{duplicate:true}`, inbox unchanged |
| 6 | `POST /webhooks/not-a-provider` | `x-hub-signature: garbage` | 202 `accepted` | 404 (unknown provider) or 401 |
| 7 | `POST /webhooks/HubSpot` | `evt-2` without `payload` | 500 HTML `ZodError` | 400 JSON |
| 8 | `POST /api/conflicts` | `{resource, localId, externalId, payload:{local, external}}` | 201, `conf-1` | 201 |
| 9 | `GET /api/conflicts` | none | 404 HTML (no route) | 200 list containing `conf-1` |

Rows 4 and 5 are the pair to keep as a permanent test. Every webhook bug in production eventually shows up as "the same event did something twice".

## 8. Senior Review Findings

| ID | Severity | Finding | Evidence | Fix |
| --- | --- | --- | --- | --- |
| F1 | High | No webhook signature verification; raw body unavailable | index.ts:9, 31-33; spoofed request accepted | E3 |
| F2 | High | No webhook dedupe at all | `evt-1` accepted twice | E4 |
| F3 | High | Webhook payload discarded after "accepted" | index.ts:33 | E4 inbox |
| F4 | Medium | Malformed webhooks give 500, inviting endless retries | missing `payload` returned 500 | E8 |
| F5 | Medium | Sync queued for unknown or `reauth_required` connections | `conn-404`, `conn-2` queued | E1 |
| F6 | Medium | Duplicate queued runs; cursor not carried forward | `run-4`, `run-5`; `cursor: null` | E1, E2 |
| F7 | Medium | No worker, retries, or backoff | no consumer | E5, E7 |
| F8 | Low | Conflicts are write-only | `GET /api/conflicts` returned 404 | E9 |
| F9 | Low | Provider name unvalidated | `/webhooks/not-a-provider` accepted | Allow-list plus a per-provider secret |
| F10 | Info | No auth on operator routes | whole file | Session auth + roles |

Strengths to keep: fast 202 acknowledgements, a run model with status, cursor, and logs (exactly what operators need), useful seed log lines, the `ExternalMapping` unique key in the schema, and zod stripping on conflicts that keeps `id` server-owned.

## 9. Cross-Stack Comparison (TypeScript vs the `-net` twin)

| Concern | TypeScript (this repo) | .NET twin `Program.cs` |
| --- | --- | --- |
| Webhook dedupe | **none** (verified) | in-memory `HashSet` keyed `provider:eventId`; duplicate returns 200 `{duplicate:true}` |
| Dedupe durability | n/a | lost on restart; `HashSet` is not thread-safe under concurrent deliveries |
| Signature check | none | none |
| Shape validation | zod (4 fields, payload required) | record binding only |
| Sync route checks | none | none |
| Connection status type | string | `ConnectionStatus` enum (`Connected`, `ReauthRequired`, `Disabled`) |
| Accepted Location headers | none | `/api/sync-runs/{id}` and `/webhooks/{provider}/{eventId}`, neither of which is a GET route |
| Conflicts | create only | create only, `ResolvedAt` field present but never set |
| Health route | yes | no |

The .NET twin implements layer 1 of section 4.2 (in memory) and this app implements none. Porting the twin's `HashSet` pattern to a `Set` is E4's first step.

## 10. Debugging Scenarios

1. **"We got the same contact twice."** Look for a repeated `eventId` in webhook traffic (F2). Then ask whether a mapping upsert would have caught it (section 4.2, layer 2).
2. **"Someone injected fake events."** There is no signature check (F1). Check whether events came from a provider IP range, then implement E3.
3. **"The provider keeps retrying the same event for days."** Your endpoint returns 5xx for it (F4). Return 4xx, or 2xx plus a dead-letter record.
4. **"Stripe sync keeps failing."** `conn-2` is `reauth_required`. The fix is a human re-authorizing, not more retries (F5).
5. **"Records are missing after a crash."** Check the order of the cursor save and the write (section 4.3). Saving the cursor first skips data.
6. **"Sync run says failed but no detail."** Logs need the provider status code, the retry attempt, and a request ID, without tokens (E7, E10).

## 11. Contribution Practice

Good first tickets: E1, E2, E8, `GET /api/sync-runs/:id`, and a conflict list route.

Mid-level tickets: E3 (signatures, including the raw-body change), E4 (dedupe + inbox), E5 + E7 (retry worker), E9 (conflict resolution), E10 (redaction).

Senior projects: a provider adapter interface with two real-shaped adapters, a sync consistency model (which side wins, when), backfills and provider migrations, and encrypted token storage with key rotation.

## 12. Interview Prep From This App

- **System design:** "Design Zapier-lite sync operations." Cover OAuth tokens (encrypted, refreshable), webhooks (verify, dedupe, inbox), polling with cursors, retries with jitter, mappings, conflicts, and operator tooling.
- **Code review:** given lines 31-34, list four missing steps (signature, dedupe, storage, 4xx for bad events).
- **Concept:** why HMAC verification needs the raw body, and why re-serialising JSON breaks it.
- **Trade-off:** save the cursor before or after writing, and what each order costs on a crash.

## 13. Risk Register

| Risk | Evidence | Impact | Confidence | Suggested fix |
| --- | --- | --- | --- | --- |
| Webhook signature missing | index.ts:31-33, probe | Spoofed events | High (run) | E3 |
| No dedupe at all | probe (`evt-1` twice) | Duplicate side effects | High (run) | E4 + mappings |
| Events not persisted | index.ts:33 | Data loss after 2xx | High (read) | Inbox table |
| Tokens are schema-only | schema.prisma:21-22 | Token security incomplete | Medium | Encryption service |
| Retry storms from 5xx | probe | Provider load, noisy logs | Medium | E8 |

## Verification Notes

Refined on 2026-10-06 against the committed code.

What was run:

- `server/src/index.ts` was copied to a scratch folder, its imports were pointed at already-installed Express 4.22, zod 3.25, and cors 2.8, and helmet was replaced by a pass-through stub (security headers were **not** verified). The copy was run with `node --experimental-strip-types` (Node 22.16) and probed with `fetch`: syncs for `conn-404` and twice for `conn-2` (all 202), `evt-1` twice (202 both times), the spoofed provider (202), the missing payload (500), a conflict create (201), and `GET /api/conflicts` (404).
- The E3, E4, E5, and E6 reference solutions passed with `node --test` (4 tests).

Not run: `npm install`, `tsc`, Prisma, Vite, the React client, and the .NET twin.
