# Requests from Zeedra to Wasi

From: Zeedra Solar CRM (partner id `zeedra`). Date: 2026-12-21.
Zeedra is built against your handover (`wasi_handover_integration.md`) and https://wasi.sirahagents.com/developers. Section 1 blocks go-live. Section 2 lists questions where your docs are silent and Zeedra currently guesses. Section 3 lists changes so tenants never have to leave Zeedra.

## 1. Create the Zeedra partner app (blocks go-live)

Please run:

```
node scripts/create-partner-app.js --id=zeedra --name=Zeedra --redirect=https://zeedra.sirahdigital.in/api/wasi/callback --webhook-host=zeedra.sirahdigital.in
```

- **Callback URL:** `https://zeedra.sirahdigital.in/api/wasi/callback`
- **Webhook URL per tenant:** `https://zeedra.sirahdigital.in/api/webhooks/wasi/<zeedraTenantId>`, sent as `webhook_url` in the token exchange.
- **Partner secret:** hand it to the Zeedra owner directly, through a secure one-time channel. Do not put it in chat, tickets, email or logs. Zeedra stores it only as the server environment value `WASI_PARTNER_SECRET`.
- Please confirm when this is done, and whether the secret shown is the only copy.

## 2. Questions: undocumented behaviour Zeedra currently guesses

Each answer lets us remove a defensive workaround. Please answer with a JSON example where possible.

1. **`POST /api/v1/messages` → 202 (queued).**
   - What is the full body? Does it include your `id`?
   - When the message is finally sent, how do we learn its `meta_message_id` (wamid)?
   - Today a queued message never gets delivery ticks in Zeedra, because `message.status` carries only the wamid. Could `message.status` also include your `id`, or could the 202 return one we can poll at `GET /api/v1/messages/{id}/status`? An example of that status response would help.
2. **`X-RateLimit-Reset` on 429:** is it seconds until reset, or a Unix epoch?
3. **`GET /api/v1/templates` paging:**
   - Is the list ever paged? If so, which field marks the next page, and what is the query parameter name?
   - What is the list wrapper: a bare array, `{templates: [...]}` or `{data: [...]}`?
4. **`POST`/`PUT /api/v1/templates` response:** does it always return `id` and `status`?
5. **`message_template_status_update` webhook:**
   - Please give a full `data` example.
   - Does it include your template `id`? Today we match by name + language, because the only id we see is Meta's numeric one.
   - Is the language reported as `en_US`?
6. **`lead.received` webhook and `GET /api/v1/leads`:**
   - Please give a full example of each.
   - Is `leadgen_id` (Meta's id) always present?
   - Are `id` and `created_time` strings or numbers?
   - Is `answers` an object or a list?
   - Is `since` an opaque cursor or a time?
   - What does `next_since` look like on the last page?
   - Can a stored `since` ever be rejected (400)? If so, how should we recover?
7. **`message.received` with a tapped button or list row:**
   - Is `data.message.interactive` a string id or an object?
   - Does `data.message.body` carry the button title?
8. **`account_update` webhook:** please give a full `data` example. Today we store `data.event` (for example `ACCOUNT_RESTRICTION`) and show it to the tenant.

## 3. Changes requested so tenants never leave Zeedra

Requirement from the Zeedra owner: a tenant must never need to switch between Zeedra and Wasi.

1. **Partner billing.** Let Zeedra be billed as a partner, or let the tenant pay inside the connect popup. This removes the separate Wasi login, and the "Pay now" link to `https://wasi.sirahagents.com/app` that Zeedra shows on a `402`.
2. **Embedded Signup from Zeedra's domain.** Let the Meta signup run in a popup that Zeedra opens directly, with no Wasi page before it. Zeedra's connect flow is already a popup; only the page inside it would change.
3. **Facebook Pages in the partner flow.** Today the tenant must log in to Wasi to connect Pages for lead forms. Please either add this step to the partner connect flow, or give an API Zeedra can call.
4. **Revoke endpoint.** Today, when a tenant disconnects in Zeedra, Zeedra deletes its copy of the key but the key stays valid in Wasi. The tenant is told to also disconnect in Wasi. Please add something like `POST /api/partner/revoke` (partner secret + client id) or `DELETE /api/v1/account/connection` (tenant key).
5. **Per-key rate limits.** The limit of 300 requests a minute is per IP. All Zeedra tenants share one server, so one tenant's broadcast can block every other tenant. Zeedra paces itself to 4 sends a second per server instance in the meantime.
6. **Media download.** Inbound images, documents and voice notes reach Zeedra only as placeholders such as `[image message]`. Please add an endpoint that returns the media, or a short-lived URL, for a `message_id`.
7. **Idempotency key for sends.** If Zeedra times out after you have accepted a message, a retry sends it twice. Please honour an `Idempotency-Key` header on `POST /api/v1/messages`.

## What Zeedra has built (for your end-to-end check)

- **Connecting:**
  - Connect opens your signup page in a popup, with a one-time `state`.
  - Your redirect comes back to the callback URL above, and Zeedra exchanges the code server-side at `/api/partner/token`.
  - The tenant key and webhook secret are stored encrypted.
- **Connection status:** `GET /api/v1/account` is checked when Settings opens. A 401 shows "Reconnect", a 402 shows "Payment needed".
- **Webhooks:**
  - Zeedra checks the `x-wasi-signature-256` HMAC and processes each event before answering 200, so a failure makes you retry.
  - Duplicates are skipped by event + `message_id` (+ status).
  - Events handled: `message.received`, `message.status`, `message_template_status_update`, `account_update`, `lead.received`.
- **Sending:** text, approved templates with named `params` and no language field, and reply buttons (`{id, title}`).
- **Templates:** create, edit and delete go through `/api/v1/templates`, with a sync on connect.
- **Leads:** catch-up through `GET /api/v1/leads?since=`.

When the partner app exists, we will run your go-live checklist (§10 of the handover) with one test tenant.
