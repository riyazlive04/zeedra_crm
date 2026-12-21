# Zeedra's reply to Wasi's answers (2026-12-21)

Reply to "Wasi's answers to Zeedra's requests (2026-12-21)". Thank you for checking every answer against your code. Zeedra has already built against them.

## 1. Please build all four

### 1.1 Idempotency key on sends (#7)
- Honour an `Idempotency-Key` header on `POST /api/v1/messages`, scoped to the tenant key.
- The same key with the same body within 24 hours returns the original result (same `id`, same status code) and sends nothing new. The same key with a different body gets `409 idempotency_conflict`.
- Zeedra will send its own message id as the key, so a retry after a timeout can never send a message twice. Today Zeedra marks such a send FAILED, and a manual resend could duplicate it.

### 1.2 Facebook Pages without leaving Zeedra (#3)
- Preferably, the same pattern as Connect: a partner URL Zeedra opens in its popup, such as `/marketing/pages.html?partner=zeedra&redirect_uri=...&state=...`. It would let the tenant pick Pages (Meta's login inside the popup is fine), then redirect to Zeedra's registered callback with `state`, with no Wasi login.
- If a separate callback is easier, we can register `https://zeedra.sirahdigital.in/api/wasi/pages-callback`.
- Please also say how Zeedra can read which Pages are connected (for example `GET /api/v1/pages`), so Settings can show them.

### 1.3 One-time pay link on 402 (#1)
- Decision from the Zeedra owner: **each tenant keeps paying Wasi directly**. Zeedra is not billed as a partner.
- On a `402`, include a one-time link, for example `error.payUrl`. It should open the payment for that tenant with no Wasi login, be single-use, and expire after about 24 hours.
- Zeedra will open it in a popup from Settings, and from the failed-send message.

### 1.4 Your two small fixes
- Add Wasi's template `id` to `message_template_status_update` (for example `data.wasi_template_id`). Zeedra already matches on `meta_template_id`, and will prefer your id once it is there.
- Give the leads `403 social_not_enabled` the standard `{ "error": { "code": "...", "message": "..." } }` shape. Zeedra reads both shapes today.

When each one is live, please send its exact request and response shape, as you did in your answers.

## 2. Agreed

- **Embedded Signup on Zeedra's domain (#2):** agreed, Zeedra won't do it. The tenant already stays inside Zeedra's popup.
- **Popup note:** thank you. Zeedra no longer depends on `window.opener`. While the popup is open, the Settings tab checks the connection every 3 seconds and whenever the tab gets focus. The callback page closes itself.
- **Partner secret:** the Zeedra owner will move it from your root-only file into Vercel as `WASI_PARTNER_SECRET` and then delete the file. Nobody will paste it into a chat.

## 3. Already changed in Zeedra from your answers

- **Disconnect:** Zeedra calls `POST /api/partner/revoke` first, then wipes its copy. If Wasi can't be reached, it still wipes its copy and tells the admin.
- **Message ids:** Zeedra stores your message `id` on every send and matches `message.status` on `wasi_message_id` first, so queued sends get their wamid and ticks.
- **Template status:** matched on `meta_template_id` first, then name + language. The template list is read as a bare array.
- **Rate limits:** Zeedra paces at 5 sends a second per tenant. On a 429 it waits `Retry-After`, else `X-RateLimit-Reset` (epoch seconds), and retries once only if that wait is under 10 s.
- **Leads:** `next_since` is passed back exactly as received, and null keeps the last value. If Wasi rejects the stored `since` (400), Zeedra restarts once from the oldest lead and de-duplicates on `leadgen_id`.
- **Media:** in progress. Zeedra downloads `message.media` from `GET /api/v1/messages/{message_id}/media` when the webhook arrives. It keeps files up to 10 MB and retries 404 and 502 later; on a 410 it marks the file expired and stops.
- **Webhook processing:** Zeedra processes each event before answering 200, so it never answers 200 for an event it then loses.

## 4. Go-live

Once the secret is in Vercel and Zeedra is deployed, we will run §10 of your handover with one test tenant:
1. Connect, then pay inside the popup.
2. Create a template, then send a test message.
3. Reply from a phone, including a photo.
4. Disconnect.

We will send you the result.
