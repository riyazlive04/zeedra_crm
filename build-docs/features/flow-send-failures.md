# Flow send failures: stop, show why, retry

Status: **approved** (owner, 2026-12-23). Built and tested; release pending.

## Purpose
- When Wasi refuses a flow message, `advanceRun` logs `failed: …` and still moves on. The lead then shows "waiting for reply" to a message they never got, and later takes the "No reply" path (production: jeshee, `sd_welcome_message`, `consent_required`).
- The flow screen never shows the reason, and there is no retry.
- The ✕ count on a step is all-time, so it never drops after a fix.

## Behaviour
| Case | Today | New |
|---|---|---|
| Refused (consent, opted out, template, reconnect, payment…) | moves on | run FAILED, stays on that step, reason stored |
| WhatsApp busy (429, not accepted) | moves on | tried again by the scheduler up to 3 times, then FAILED |
| Wasi unreachable or timed out | moves on | FAILED, manual retry only: the message may have gone out, so an automatic retry could send it twice |
| Accepted, then reported failed by a later receipt | stays "waiting for reply" | FAILED, if the run is still waiting right after that message |
| Never connected (SIMULATED) | moves on | unchanged |

## Architecture
- `whatsapp.ts`: `SendResult` gains `busy?: true` (429 only). Nothing else changes in sending.
- `nurture/engine.ts`:
  - `advanceRun`, message step: FAILED → log the step, then `status FAILED`, `stopReason` = the error, `currentNodeId` **kept** (today `finish` clears it). The thrown-error path does the same.
  - Busy: `nextRunAt` +5 min. Attempts = `busy` rows in `FlowStep` for this run and step.
  - `claimFailedRuns(orgId, flowId, runIds?)`: atomic claim per run (`updateMany` where FAILED → ACTIVE, count must be 1), due again in 10 min so a crash can't strand it; then `advanceRun` from the kept step. Earlier steps don't repeat.
  - `failRunForMessage(msg)`: called from `storeWaChange` when a receipt turns a message with `flowId` to FAILED. Stops the run (also one that has just finished) only if nothing newer was sent, the lead hasn't replied, and no wait after it has ended.
- API: `POST /api/flows/[id]/retry {runIds?: string[]}` (max 200; none = every failed run in the flow). `automations:manage`, own organisation only. One run answers with its result. Several are sent right after the response (`after()`, 200 s budget); any left are due for the scheduler.
- Stats API: ✕ per step = leads stopped there **now**, not all-time. The full history stays on each lead.
- UI (`RunsPanel`): failed leads first, "Failed at: Send message" and the reason, **Retry** per lead, **Retry all failed (n)**.
- Notice: salesperson (or managers) when the failure answers a customer who just wrote (`interactive`). Otherwise one notice per flow per 24 h to managers, so a broken template doesn't send hundreds.
- No migration: existing columns are enough.

## Also in this change: scheduler
- `vercel.json` runs the scheduler once a day at 02:30 UTC = 08:00 IST. Default quiet hours end at 09:00, so a delayed message is held until 09:00 and is held again the next morning: **never sent** (checked with `nextSendTime`, 4 days in a row).
- GitHub's `Scheduler` workflow is meant to cover this every 10 minutes. Seen 2026-12-22/23: it ran about every 5 hours and finished in 0–2 s; it also reports success when its secrets are missing. Not confirmed that it reaches Zeedra.
- Fix here: `vercel.json` → `0 4 * * *` (09:30 IST, outside quiet hours). The workflow fails visibly when its secrets are missing.
- Owner: a reliable 10-minute caller (cron-job.org with `CRON_SECRET`, or Vercel Pro). Waits, reply timeouts, busy retries and visit reminders depend on it.

## Impact map
- `nurture/engine.ts`: every flow, broadcast-started flows, keyword bots. A FAILED run doesn't count as "in a flow", so automation rules may message the lead again (already so for thrown errors).
- Re-entry: a FAILED run still blocks an automatic second entry when re-entry is off. "Add leads" and broadcasts still start a new run.
- `whatsapp-inbound.ts`: receipts run before the 200 to Wasi (10 s limit). The new check runs only for failed flow messages.
- `whatsapp.ts`: automations, inbox and quotations ignore the new field.
- `api/flows/[id]/stats`, `flow-editor.tsx`, `vercel.json`, `scheduler.yml`.

## Edge cases
- Actions between a message and the next wait run again when a late failure is retried (for example, a second follow-up task).
- Starting the flow again marks an earlier failed run "Entered the flow again", so both can't be sent.
- Runs that failed before this change have no stored step: shown, not retryable.
- Double click, or two people retrying: one claim wins, one message goes out.
- Lead has a newer active run in the same flow: retry refused.
- Replied STOP, or reached a stop stage since: the run stops, nothing is sent (existing checks).
- Step deleted since: "Step was deleted from the flow". `stopRunsOnMissingSteps` ignores FAILED runs.
- Retry in quiet hours: held until they end; the screen says so.
- Late or repeated failed receipt, or the lead already replied: run untouched.
- **Runs already waiting after a failed message (like jeshee) aren't changed.** Use "Add leads" after they finish, or send from the lead.

## Out of scope
- A "not sent" branch on message steps (later, if wanted).
- Automatic retry after consent is enabled or payment is made: Retry all covers it.

## Acceptance criteria
1. AC1: refused send → FAILED on that step with the reason; no later step runs.
2. AC2: Retry after the cause is fixed sends that step once and continues; earlier steps don't repeat.
3. AC3: two simultaneous retries → one message.
4. AC4: busy → tried again, at most 3 times, then FAILED.
5. AC5: unreachable → FAILED, never retried automatically.
6. AC6: later failed receipt → FAILED; not when the lead replied or the flow moved past it.
7. AC7: retry respects STOP, stop stages, quiet hours and a newer active run.
8. AC8: retry needs `automations:manage` and the same organisation.
9. AC9: the panel shows step and reason; ✕ drops after a successful retry.
10. AC10: at most one general notice per flow per 24 h; a customer who just wrote always triggers one.
11. AC11: sent, queued and simulated messages behave as before.
12. AC12: the daily run falls outside default quiet hours.
