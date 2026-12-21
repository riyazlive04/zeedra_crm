# F1: WASI core

## Purpose
A small, separate service that owns the Meta connection for all tenants: one webhook, the encrypted tenant tokens, and reliable signed delivery of events to the CRM.

## Architecture
- **App:** `services/wasi/`. Next.js 15 route handlers, Prisma, vitest for tests. The UI is only the onboarding page (F2).
  - **Database:** its own. SQLite in development, PostgreSQL in production, switched by `scripts/set-db-provider.mjs <provider> prisma/schema.prisma` (same pattern as the CRM). The Postgres migration is in `prisma/migrations/`.
  - **Prisma client:** generated to `src/generated/prisma` so it doesn't clash with the CRM's client.
  - **Startup:** `src/instrumentation.ts` calls `checkStartup()`, which exits with code 1 when `WASI_ENC_KEY` is missing or malformed.
  - **Endpoints:** `/api/health`; `POST /api/v1/ping` (authenticated, lets a client app check its credentials); `scripts/create-client.ts` registers a client app and prints its API key and signing secret once.
- **Data model:**
  - `ClientApp`: id, name, `apiKeyHash` (sha256), `signingSecret` (encrypted), `eventsUrl`. Seeded with one row for the Zeedra CRM, so other products can be added later.
  - `Tenant`: id, clientAppId, `externalOrgId` (the CRM's `Organization.id`), unique per clientApp.
  - `Connection`: tenantId, businessId, wabaId, phoneNumberId (unique), displayPhone, verifiedName, `tokenEnc`, status (`PENDING`|`CONNECTED`|`DISCONNECTED`|`RESTRICTED`|`TOKEN_INVALID`), quality, messagingLimit, coexistence, timestamps.
  - `OutboxEvent`: id (also the idempotency key), clientAppId, type, payload JSON, attempts, nextAttemptAt, deliveredAt, lastError.
- **Crypto (`lib/crypto.ts`, `node:crypto` only):**
  - AES-256-GCM with the key from `WASI_ENC_KEY` (32 bytes, base64). Each value is stored as `v1:iv:tag:ciphertext`, so the key can be rotated later.
  - HMAC-SHA256 for signing.
- **CRM → WASI authentication:**
  - Headers: `Authorization: Bearer <apiKey>`, `X-Wasi-Timestamp`, and `X-Wasi-Signature` = HMAC(signingSecret, `${ts}.${rawBody}`).
  - Requests more than 5 minutes off the server clock are rejected. Keys are compared in constant time.
- **Meta webhook `/api/meta/webhook`:**
  - `GET` answers Meta's verify handshake.
  - `POST` requires a valid `X-Hub-Signature-256` and **rejects with 401 when `META_APP_SECRET` is unset** (fail closed).
  - Each change is routed by `phone_number_id` or `waba_id` to a Connection, then turned into an OutboxEvent. The handler responds 200 quickly, with no work done inline.
- **Event ids:** deterministic (`msg:<wamid>`, `status:<wamid>:<status>`), so a webhook Meta sends again queues nothing new.
- **Outbox dispatcher:**
  - Run by a cron route `/api/cron/dispatch` (`Authorization: Bearer $CRON_SECRET`, header only) and also via `after()` right after each webhook that queued something.
  - POSTs to `ClientApp.eventsUrl`, signed the same way, with header `X-Wasi-Event-Id`. Redirects are refused and the timeout is 10 seconds.
  - Retries with exponential backoff (1 min, doubling, capped at 1 h). An event still undelivered 72 h after it was created is marked dead and logged as an error.
  - Delivered events are purged after 7 days.

## Impact map
- **New:** everything under `services/wasi/`, plus a CI job running WASI's tests.
- **CRM:** none in F1. The events endpoint is added in F3.
- **Root repo:**
  - `.gitignore` covers WASI's `.env*`, `.next`, generated client and `*.db`.
  - The root `tsconfig.json` and `.dockerignore` exclude `services`.
  - `scripts/set-db-provider.mjs` takes an optional schema path.
  - CI has a `wasi` job (`npm ci`, generate, typecheck, test).
  - `docs/DEPLOYMENT.md` has a WASI section.

## Edge cases and failure modes
- **Bad or missing Meta signature:** 401, nothing stored.
- **JSON that doesn't parse:** 400.
- **Unknown phone or WABA ID:** acknowledged with 200 (so Meta stops retrying) and logged at warning level.
- **Meta sends the same webhook again:** the OutboxEvent carries Meta's message or status ID, the CRM de-duplicates by `providerId`, and the dispatcher treats a 2xx response as delivered.
- **CRM down:** events wait in the outbox and are retried, so nothing is lost. Order isn't guaranteed; the CRM already handles out-of-order statuses by rank.
- **Encryption key missing or wrong length:** the service refuses to start.
- **A token is never logged:** the logger redacts `token`, `secret` and `authorization` fields.
- **Concurrent dispatchers:** each event is claimed with a conditional `updateMany` that sets a 60-second lease (`lockedUntil`) only if the event is still free. Only one run can win the claim. This works on SQLite and Postgres; `SKIP LOCKED` was dropped because it is Postgres-only.

## Acceptance criteria
- AC1: Webhook POST with a valid signature returns 200 and creates one OutboxEvent per message or status.
- AC2: Missing or invalid signature returns 401, and an unset `META_APP_SECRET` also returns 401.
- AC3: The verify handshake echoes `hub.challenge` only when the token matches.
- AC4: Encryption round-trips; a tampered ciphertext fails to decrypt.
- AC5: CRM requests are rejected for a bad key, a bad signature, or a timestamp more than 5 minutes off.
- AC6: Dispatcher signs events; a CRM 500 schedules a retry with backoff; a 2xx sets `deliveredAt`; two parallel dispatch runs never double-send.
