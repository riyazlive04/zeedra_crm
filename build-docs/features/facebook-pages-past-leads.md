# L2: Connected Facebook Pages and past leads

## Purpose
- Settings can't say whether a Page is connected, or which one. `leadPages` only lists Pages that already sent a lead.
- "Import recent leads" can't bring in leads submitted before the Page was connected. It reads `GET /api/v1/leads`, which holds only leads Wasi has already stored. After a first connect it answers "0 new of 0 checked", shown as a success.
- Wasi can pull past leads from Meta (`importPastLeads`), but only from its own logged-in screen. Its API has no route for it, nor for listing Pages (`/api/v1/pages` was 404 on 2026-12-25).

## Architecture
### Wasi (repo Jesheeba/Wasi), first
- `GET /api/v1/pages` → `{pages: [{page_id, name, enabled, subscribed, last_error, connected_at, import: {status, imported, skipped, error, finished_at}}]}`. Never returns the token.
- `POST /api/v1/pages/:page_id/import-leads` → 202; runs in the background. 404 for a Page of another account; 409 when one is already running.
- Migration: import status columns on `meta_lead_pages`. A run left "running" for over 15 minutes (restart) counts as failed.
- API-started imports don't forward `lead.received` per lead: Zeedra pulls them, so there's no burst of hundreds of webhooks.
- Both use the tenant's API key and the existing 401/402/403 answers.

### Zeedra
- `src/lib/services/wasi-pages.ts`: list Pages, start an import.
- Route `/api/integrations/facebook-pages` (`settings:manage`): GET list, POST start import.
- Card:
  - Status line: "Connected: <Page name>", "Not connected", or "Needs reconnecting" with the reason. "Couldn't check" when Wasi is unreachable, never "Not connected".
  - "Pull past leads" per Page, with progress and the result (new, already here, not imported).
  - "Import recent leads" is renamed "Check for missed leads"; 0 results says so and points to "Pull past leads".
  - Returning from the connect tab refreshes the Page list.
- Past leads run no automations: no welcome message, flows, or tasks. A lead is "past" when Wasi received it (`created_at`) over 24 h after it was submitted (`created_time`). Same rule for webhook, button, and scheduler.

## Impact map
- `wasi-leads.ts` ingest: used by the webhook, button, and scheduler. Past leads must skip triggers in all three, and new leads must still fire them.
- `leads.ts`: `createLead` and `requalify` fire triggers; `importLeads` is the existing path without them, and is reused.
- `facebook-leads` route: needs a deadline and `maxDuration`; a large pull resumes from the cursor.
- Wasi `saveLead`: shared by its webhook and own import screen; their forwarding stays unchanged.

## Edge cases
- Page already linked to another Wasi account: Wasi never moves it, so it isn't listed here.
- Meta keeps lead-form submissions for 90 days; older ones can't be pulled.
- Page token expired or permission missing: import fails with a reason and "Connect again".
- Double click, two admins, or a repeated pull: 409 or no duplicates (unique `leadgen_id`).
- Zeedra deployed before Wasi (404): the card says "Couldn't check"; nothing else breaks.
- No phone number: recorded under "Not imported recently", as today.

## Acceptance criteria
1. A connected Page with no leads shows its name and "Connected".
2. No Pages, a Page needing reconnection, and Wasi unreachable each show their own state.
3. "Pull past leads" brings Meta's past submissions into Leads; a second pull adds 0.
4. Past leads send no message and start no flow or automation, by any path; a new lead still does.
5. A tenant can't list or import another tenant's Page, and no response contains a token.
6. A failed pull shows the reason, never a success message.
7. Existing lead, webhook, and flow tests pass in both repos.

## As built (2026-12-25)
- Past leads go through `createLead` with `past: true`, not `importLeads`: it keeps the form's consent and links each submission to its lead.
- New column `Lead.pastLead`: "no response" rules skip a past lead until someone contacts it, or the scheduler would message it later.
- An old "yes" to a consent question never changes a consent already set on an existing lead.
- Each assignee gets one notification per run.
- If the card is closed during a pull, the leads come in on the next visit or scheduled run.
