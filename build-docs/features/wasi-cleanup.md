# W1: Remove the gateway; settings and encryption helper

## Purpose
Zeedra must not run its own gateway (handover §1). Remove the `services/wasi` work and prepare what every other feature needs: Wasi settings and encryption for per-tenant secrets.

## Architecture
- **Delete:** `services/wasi/`, the `wasi` CI job, the WASI section of `docs/DEPLOYMENT.md`, and the second argument of `scripts/set-db-provider.mjs` (nothing uses it now).
- **Repo files:** revert the `services` entries in the root `tsconfig.json`, `.dockerignore` and `.gitignore`.
- **As built:** the CRM's code for the old protocol went too: `src/lib/wasi.ts`, the old `/api/webhooks/wasi` route and the WASI branch of `sendWhatsApp`. Nothing could reach it, and it read the settings W1 removes.
  - Kept: `processWaChange`, `isWhatsAppConnected` and `whatsappView`, the Settings card, `ProcessedWasiEvent`, and the CRM test database.
  - Tests: `wasi-send` and `wasi-connection` are replaced by `whatsapp-inbound.test.ts` (same pipeline scenarios, calling `processWaChange` directly), `whatsapp-send.test.ts` (legacy and simulated regression) and `secret-box.test.ts`.
  - The root config files, CI and `set-db-provider.mjs` are byte-identical to before the gateway work.
- **Settings (`.env.example`):** `WASI_URL`, `WASI_PARTNER_ID` (`zeedra`), `WASI_PARTNER_SECRET`, `WASI_REDIRECT_URI` (the exact registered callback) and `DATA_ENCRYPTION_KEY` (32 bytes, base64). They replace `WASI_API_KEY` and `WASI_SIGNING_SECRET`.
- **`src/lib/secret-box.ts`:** AES-256-GCM `seal()` / `open()`, stored as `v1:iv:tag:ct` (same design as the removed WASI crypto, which was already tested). Throws a clear error when the key is missing or malformed.

## Impact map
- CI (`.github/workflows/ci.yml`), root config files, `docs/DEPLOYMENT.md` and `.env.example`.
- `src/lib/wasi.ts` is replaced in W2 (bearer-key client) and W3 (webhook signature).
- Nothing in the running app depends on `services/wasi`.

## Edge cases and failure modes
- **Missing `DATA_ENCRYPTION_KEY`:** connecting fails with a clear error; sending for unconnected organisations is unaffected.
- **Key lost or rotated:** stored Wasi credentials can't be decrypted, and the tenant must reconnect. The Settings card shows "Reconnect".

## Acceptance criteria
- AC1: `services/wasi` and all references to it are gone; CI has no `wasi` job; the root typecheck and tests pass.
- AC2: `seal`/`open` round-trip; tampered ciphertext, a wrong key and a missing key all fail.
