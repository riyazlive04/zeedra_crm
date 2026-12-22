# Wasi account links: connect Facebook Pages and pay without a Wasi login

## Purpose
"Connect Facebook Pages" and "Pay now" linked to `https://wasi.sirahagents.com/app`. That page needs a Wasi login, and since 2026-12-22 it has no Pages button, so tenants hit a dead end (KL Solar Tecj could not connect a Page). Wasi's "Account links" (built 2026-12-21, developers page "Account & limits") give a one-time link that needs no login.

## Wasi contract (developers page, read 2026-12-22)
- `POST /api/v1/account/links`, `Authorization: Bearer <tenant key>`, body `{"purpose": "facebook_pages" | "pay"}`.
- `201 {url, purpose, expires_at}`. The link works once, for 30 minutes. Make a new one on every click. The token is in the `#` fragment.
- Errors use `{error: {code, message}}`: `403 social_not_enabled`, `409 lead_ads_unavailable`, `409 no_plan`, plus the general `401` (key cancelled) and `402` (unpaid). `pay` still works while the account answers 402.

## Architecture
- `createAccountLink(orgId, purpose)` in `src/lib/wasi.ts`: calls Wasi through `wasiRequest`, maps each error to a plain message (`ApiError`), and returns `{url, expiresAt}`. 401/402 also set `wasiStatus` (same as `refreshAccount`). The link is never stored or logged: logs carry only org, purpose and HTTP status.
- `POST /api/wasi/account-link` (`settings:manage`), body `{purpose}`. Returns 400 when no WhatsApp is connected.
- Client `openWasiLink(purpose, onReturn)` in `settings-panels.tsx`: opens a blank tab during the click (so pop-up blockers allow it), cuts `opener`, then points the tab at the url as-is (fragment kept). It calls `onReturn` once, on the next window focus (30 min cap). `popup.closed` isn't used: a cross-origin page can make it read `true` right away.
  - Facebook card: "Connect Facebook Pages" button → on return, "Import recent leads" runs once (which refreshes the card). The card tells the tenant to log in to Facebook as a full admin of the Page and allow every permission.
  - WhatsApp card: "Pay now" button (`purpose: "pay"`) → on return, the status is refreshed from Wasi.

## Impact map
- `src/lib/wasi.ts`: new function only; `wasiRequest` / `statusFromHttp` reused unchanged.
- `settings-panels.tsx`: `FacebookLeadsCard`, `WhatsAppCard` (Pay now). "See details" on a WhatsApp notice still links to Wasi's app (no account-link purpose for it).
- `Organization.wasiStatus`: set to `reconnect_needed` / `payment_needed` on 401/402, the same as the other Wasi calls.
- No schema change.

## Edge cases
- No WhatsApp connected → 400 "Connect WhatsApp above first", no Wasi call. Button disabled in the card.
- Unreadable stored key → reconnect message, status `reconnect_needed`.
- Network or timeout → "Wasi could not be reached", 502.
- 201 without an https `url` → treated as unavailable (502), nothing opened.
- Pop-up blocked → toast asking to allow pop-ups; no link is created.
- A second click makes a new link; the old one just expires.

## Acceptance criteria
1. The route sends `{"purpose":"facebook_pages"}` (or `pay`) with the tenant's key to `/api/v1/account/links` and returns the url unchanged, `#` fragment included.
2. 403 `social_not_enabled`, 409 `lead_ads_unavailable`, 409 `no_plan`, 401, 402 and network failure each return their plain message; 401/402 set `wasiStatus`.
3. No log line contains the link or its token.
4. The card has a "Connect Facebook Pages" button and no link to Wasi's app; on return it runs the import once.
5. "Pay now" uses a `pay` link instead of Wasi's app.
