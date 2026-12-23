# M1–M3: Marketing consent (opt-in) per lead

## Purpose
- Wasi refuses a **Marketing** template to a contact with no recorded opt-in: `409 consent_required` (seen in production 2026-12-22 on `sd_welcome_message`). A lead form or a "hi" message does **not** count as opt-in (Wasi /developers).
- Today Zeedra has no marketing-consent field and never tells Wasi about consent. `Lead.whatsappOptIn` only means "has not replied STOP" and stays as it is.
- Goal: the team records consent on the lead (switch on/off), flows record it from a chat tap, form leads that ticked a consent question get it automatically, and Zeedra passes it to Wasi on each send.

## Wasi contract (from /developers, 2026-12-23)
- `POST /api/v1/messages` takes optional `optIn: {method, note?}`, which records the opt-in before the send.
- `method` is one of `website_form | in_store | existing_customer_agreement | other`.
- `POST /api/v1/contacts/consent {phone, status: opted_in|opted_out, method, note}`.
- **An opt-out is final from the API side.** A later API opt-in is refused with `contact_opted_out`; only the customer can undo it by replying START.
- Errors: `409 consent_required` (no opt-in recorded, and the business has not confirmed Settings → Marketing consent); `409 contact_opted_out` (never retry).
- Not documented (ask Wasi): whether `optIn` on a send needs `method`; whether a START reply sets `opted_in` at Wasi.

## Architecture
- **Data (Lead, migration):**
  - `marketingConsent String?`: `OPTED_IN | OPTED_OUT | null` (null = unknown).
  - `marketingConsentMethod String?`: one of Wasi's 4 methods.
  - `marketingConsentNote String?`, max 200 characters.
  - `marketingConsentAt DateTime?`.
  - Every change is also written to the lead's timeline (who, method, note), so there is an audit trail without a new table.
- **One service:** `setMarketingConsent(orgId, leadId, value, {method, note, actorId?})` in `services/leads.ts`. All paths use it: UI, flow action, form import, STOP/START, the Wasi error mapping.
- **Switching it off (decision for approval):** OFF is **Zeedra-only**. Zeedra stops sending Marketing templates to the lead, and does not send `opted_out` to Wasi, because that can't be undone by the team. The irreversible Wasi opt-out happens only when the customer replies STOP; Wasi handles STOP itself.
- **Send path** (`sendWhatsApp`, template sends only):
  - Lead `OPTED_OUT` and template category `MARKETING` → refused locally: "Marketing is switched off for this lead."
  - Lead `OPTED_IN` → the payload carries `optIn: {method, note}`, which records it at Wasi with no separate sync.
  - Unknown → sent as today, and Wasi decides (the business may have confirmed consent in Wasi Settings).
  - Wasi `consent_required` → error text: "No marketing opt-in recorded for this lead. Turn on Marketing consent on the lead, or confirm consent collection in Wasi Settings."
  - Wasi `contact_opted_out` → the lead is set to `OPTED_OUT` (note "Opted out at WhatsApp"), with a clear error.
- **UI (lead page, next to the existing WhatsApp opt-in):** a "Marketing messages" switch. Switching it **on** asks for how consent was collected (the 4 methods, in plain words) and an optional note. Switching it **off** asks for a short confirmation. It needs `leads:edit`.
- **M2, flow action:** a new `SET_MARKETING_CONSENT {value}`, labelled "Record marketing consent" (on → method `other`, note "Agreed in WhatsApp chat · flow <name>"; off → `OPTED_OUT` locally). It is placed after a "Yes, send updates" / "No" reply.
- **M3, form leads:** in `meta-lead-fields.ts`, a custom question about WhatsApp, consent, updates or offers answered yes (`yes`, `true`, `agree`, `i agree`, …) → `OPTED_IN`, method `website_form`, with the question text as the note. A no or a missing question → unknown.

## Impact map
- `prisma/schema.prisma` (Lead + migration).
- `src/lib/services/leads.ts` (new service; createLead for M3).
- `src/lib/whatsapp.ts` (payload `optIn`, local refusal, error mapping): every send path uses it (inbox, automations, flows, broadcasts, quotations). **Could break:** sends to unknown leads must be unchanged (regression test).
- `src/lib/validators.ts` + `api/leads/[id]` (PATCH fields; a `method` value outside the 4 is refused).
- `src/components/leads/lead-workspace.tsx` (the switch).
- `src/lib/nurture/types.ts`, `nurture/engine.ts`, `flow-editor.tsx` (M2 action), `api/flows/[id]` schema.
- `src/lib/nurture/engine.ts` STOP/START: STOP also sets `OPTED_OUT`; START sets `OPTED_IN`, method `other`, note "Replied START".
- `src/lib/meta-lead-fields.ts`, the Wasi lead import (M3).
- Broadcast preview: the count of leads skipped as "marketing off" for Marketing templates.
- Not touched: Wasi Settings → Marketing consent (there is no API for it).

## Edge cases and failure modes
- **Phone shared by two leads:** each lead holds its own consent; Wasi keys on the phone, so the last opt-in sent wins. This is documented, not solved.
- **Switched on by mistake:** switching it off stops Zeedra's sends at once. Wasi keeps the opt-in, which is harmless, since Zeedra is the only sender.
- **Customer opted out at Wasi:** a team member who switches it on is told "Opted out at WhatsApp; only the customer can undo it by replying START", and the next send's `contact_opted_out` turns it off again.
- **Wasi down or 5xx:** the send fails as today; consent stays stored, and the next send carries `optIn` again.
- **Utility templates and normal chat:** never blocked by this switch.
- **Bad input:** `method` is not in the list, or the note is over 200 characters → 400.
- **Form answers:** an ambiguous answer ("maybe") → unknown, never opted in.
- **Permissions:** `leads:edit`, with lead scope as for other lead fields.

## Acceptance criteria
1. **AC1:** switching on with a method saves consent and a timeline entry. The next template send to that lead carries `optIn {method, note}`.
2. **AC2:** switching off → a Marketing template to that lead is refused before calling Wasi; a Utility template and a normal text still send.
3. **AC3:** a lead with unknown consent → the send payload is unchanged from today (regression).
4. **AC4:** Wasi `consent_required` → the step fails with the new clear text; `contact_opted_out` → the lead becomes `OPTED_OUT`.
5. **AC5 (M2):** the flow action records consent from a tap, and a following Marketing template goes out with `optIn`.
6. **AC6 (M3):** a form answer "Yes" to a WhatsApp consent question → `OPTED_IN`, method `website_form`; "No" or no question → unknown.
7. **AC7:** STOP → `OPTED_OUT`; START → `OPTED_IN`, method `other`.

## As built
- **M1 (2026-12-23):**
  - `src/lib/marketing-consent.ts` holds `setMarketingConsent`; a repeat with the same value and method is a no-op. Methods, labels and the schema are in `validators.ts`.
  - The lead switch uses `POST /api/leads/[id]/actions {action:"marketingConsent", consent}`. The switch shows on the WhatsApp tab.
  - The local block uses the template's Zeedra `category` (MARKETING), whether or not the template is approved.
- **M2 (2026-12-23):** action `SET_MARKETING_CONSENT {value}`. Flow graphs are stored as JSON, so there is no API schema change. An unknown value fails only that step.
- **M3 (2026-12-23):** `isConsentYes` / `mapMetaFields().marketingConsent` in `meta-lead-fields.ts`; `createLead(..., {marketingConsent})` saves it before LEAD_CREATED (and on a repeat enquiry). Open: Meta's own form disclaimer tick boxes may not reach Zeedra in `answers` (ask Wasi); a custom question works.
