# Feature: Lead direction (Inbound / Outbound)

## Purpose
A flow starting on "New lead created" can't tell a lead who came to us (website, ads, WhatsApp) from one we went to (cold call). Each needs a different first message, and outbound leads usually have no marketing consent. Source alone almost covers it, but some leads don't fit: a WhatsApp lead we messaged first, or an exhibition lead who walked up to us. So we store a direction that the team can set while creating the lead.

## Architecture
- **Data:** `Lead.direction` enum `LeadDirection { INBOUND OUTBOUND }`, default `INBOUND`.
- **Default from Source** (one function, `defaultDirection(source)` in `src/lib/validators.ts`):
  - OUTBOUND: COLD_CALL, EXHIBITION.
  - INBOUND: everything else.
  - Used whenever no direction is given: API, import, Wasi leads, WhatsApp inbound, field check-in.
- **Create form:** an Inbound / Outbound toggle under Source. It follows Source until the user changes it by hand, and is then kept.
- **Edit:** the same toggle on the lead's contact edit. Changing it logs a SYSTEM activity ("Direction changed to Outbound").
- **Display:** an "Inbound" / "Outbound" badge on the lead header and the leads list. The leads list gets a `direction` filter (`?direction=`).
- **Flows and automations:** `direction` is added to `CONDITION_FIELDS`, so the trigger condition "Direction is Outbound" works in the flow editor and the automation board. The value is a plain lead field, so `evaluateConditions` needs no change.
- **Order:** direction is saved inside `db.lead.create` before `fireTrigger("LEAD_CREATED")`, so the trigger sees it.

## Impact map
| Area | File | Change / risk |
|---|---|---|
| Schema | `prisma/schema.prisma`, new migration | Adds the enum and the column; existing rows are backfilled from source. Postgres `CREATE TYPE` is wrapped in a DO-block guard (prod schema can drift). |
| Validation | `src/lib/validators.ts` | `direction` is optional in `leadContactSchema`. Bad values are rejected with a 400. |
| Create | `src/lib/services/leads.ts` `createLead` + bulk import | Fills the default when it's missing. A duplicate lead keeps its existing direction; a repeat enquiry doesn't flip it. |
| Import | `src/app/api/leads/import/route.ts` | Optional "Direction" column (Inbound/Outbound, case-insensitive). If it's blank or unknown, the default comes from source. |
| Public / Wasi / WA inbound / field | `api/public/leads`, `wasi-leads.ts`, `whatsapp-inbound.ts`, `field.ts` | Nothing to change: the default applies. |
| UI | `new-lead-form.tsx`, lead edit, `lead-workspace.tsx` header, leads list | Toggle, badge and filter. Accessible: a real radio group with labels. |
| Conditions | `src/lib/automation/types.ts`, `api/automations/schema.ts`, `flow-editor.tsx`, `automations-board.tsx` | A new field option. Saved flows without it are unaffected. |
| Tests | the lead-create, import, flow-trigger and automation suites | Regressions are run. |

## Edge cases
- **No direction given:** the default comes from source. A source that isn't in the list gives INBOUND.
- **Source changed after creation:** direction does **not** change by itself, because the user may have set it on purpose.
- **Duplicate phone on create:** the existing lead's direction is kept, and the repeat enquiry is logged as before.
- **Flow already started:** changing direction later doesn't restart or switch flows (same as Source today).
- **Permissions:** editing needs `leads:edit`, the same as the other contact fields. Everything is scoped to the org.

## Acceptance criteria
1. AC1: Create with `direction: OUTBOUND` saves OUTBOUND whatever the source is.
2. AC2: Create without a direction: COLD_CALL / EXHIBITION → OUTBOUND; CHANNEL_PARTNER / WEBSITE / WHATSAPP / others → INBOUND.
3. AC3: An invalid direction gives a 400 and creates no lead.
4. AC4: A flow whose trigger has the condition Direction = OUTBOUND starts for an outbound lead and not for an inbound one, on creation.
5. AC5: An automation rule with the same condition behaves the same way.
6. AC6: Import: the "Direction" column is used when it's valid; otherwise the default comes from source.
7. AC7: The migration backfills existing COLD_CALL / EXHIBITION leads to OUTBOUND.
8. AC8: Editing direction saves it and logs one activity; saving the same value logs nothing.
9. AC9: The leads list `?direction=OUTBOUND` shows only outbound leads; an unknown value is ignored.
10. AC10: A duplicate create doesn't change the existing lead's direction.

## As built (2026-12-23)
- There was no separate contact-edit form, so the edit is the header badge: editors click "Inbound ⇄" to switch it (PATCH `/api/leads/:id`, logged).
- The list shows a chip only for Outbound (Inbound is the default, which keeps the list quiet).
- Tests: `tests/lead-direction.test.ts`.
