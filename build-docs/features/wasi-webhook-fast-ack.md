# wasi-webhook-fast-ack

## Purpose
Wasi waits 10 s for a webhook answer. On 2026-12-22 KL Solar Tecj's first `message.received` (15:56 IST) took longer, so Wasi counted it as failed and redelivered it ~70 s later. The message arrived a minute late. Goal: answer in under 2 s.

## Architecture
- Before the 200 (a failure answers 500 so Wasi redelivers): org lookup → signature → dedupe (`processedWasiEvent`) → `storeWaChange` (status updates, lead find/create, message insert, `lastContactAt`) → write `processedWasiEvent` → 200.
- After the response (`after()` from `next/server`; runs after the response is sent on Vercel): for each message that was **newly inserted**, `reactToInbound` runs logActivity → notify → flows → fireTrigger (today's order), then `fetchInboundMedia`. Each step has its own try/catch that logs `[wasi] after-work failed <step> <orgId> <wasiMessageId>`.
- The insert is the exactly-once gate: a message already stored (redelivery), or a parallel insert that loses the `providerId` unique race (P2002), is not new, so its deferred work never runs.
- `[wasi] timing <event> <orgId> <status> {step: ms, …, total}` is logged for every processed delivery. `orgLookup` is the first query, so it includes a database cold start.

## Impact map
- `src/app/api/webhooks/wasi/[orgId]/route.ts`: the order of work changes; URL, signature check and event shapes don't.
- `src/lib/whatsapp-inbound.ts`: `processWaChange` is split into `storeWaChange` and `reactToInbound`. `processWaChange` remains as store followed by react, for callers that want both inline.
- `src/lib/wasi-media.ts`: no longer bound by Wasi's 10 s wait. The cron still retries any file that wasn't stored.
- Flows, automation (`fireTrigger`), activity and notifications: same calls, run after the response.
- `createLead` (new numbers) still runs its own LEAD_CREATED trigger, notify and requalify before the 200. Timing shows its cost (`leadCreate`).

## Edge cases and failure modes
- A deferred step fails: it is logged and the other steps still run. The message is already stored. As before, a redelivery doesn't redo it, because the message already exists.
- The instance dies before the after-work finishes: activity, notify and flows for that message are lost. Media is still retried by the cron. Accepted trade-off.
- Two messages from one lead in quick succession: each delivery's steps keep today's order. Across deliveries, Wasi no longer waits for message 1's flows before it sends message 2, so their after-work can overlap.
- Duplicate or parallel delivery: answered 200, and no after-work runs.

## Acceptance criteria
1. The webhook answers before slow flow, notify and media steps finish.
2. A duplicate delivery doesn't run flows again.
3. A failing deferred step is logged, and the message is still stored.
4. `message.status` still updates the outbound row.
5. A bad signature still gets 401.
6. A real event answers in under 2 s in the Vercel logs.
