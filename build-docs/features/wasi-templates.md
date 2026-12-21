# W5: Templates through Wasi

## Purpose
Templates are created, edited and deleted in Zeedra and submitted to Meta through Wasi. "Approved" shows Meta's real status, not a typed name.

## Architecture
- **`MessageTemplate` gains** `wasiTemplateId`, `wasiStatus` (`pending`|`approved`|`rejected`|`paused`|`disabled`) and `rejectionReason`.
  - `metaTemplateName` becomes the name submitted to Wasi.
  - `language` is mapped (`en` → `en_US`); `category` is mapped to Wasi's `Utility`/`Marketing`.
- **Save:**
  - A new template → `POST /api/v1/templates` with `{name, category, language, body, bodyParamExamples}`. Examples come from `leadTemplateVars` sample data.
  - An edit → `PUT /api/v1/templates/{id}`. It goes back to review, and the old text keeps sending meanwhile (Wasi handles that).
  - Delete → `DELETE`.
- **Status:**
  - `message_template_status_update` (W3) updates `wasiStatus` and `rejectionReason`.
  - "Sync from Wasi" calls `GET /api/v1/templates`, matches by id, then by name, and imports templates the tenant already has.
- **Sending (W4)** uses a template as a Meta template only when `wasiStatus = approved`. The nurture and broadcast warnings check that instead of `metaTemplateName`.

## Impact map
- `prisma/schema.prisma` and a migration.
- `src/app/api/templates/*` and `schema.ts`.
- The template editor in `settings-panels.tsx`.
- `src/lib/nurture/types.ts` (`flowWarnings`), `nurture-home.tsx` and `flow-editor.tsx`.
- `src/lib/whatsapp.ts`; seed data.

## Edge cases and failure modes
- **Names:** lowercase letters, digits and `_` only, normalised before submitting.
- **Variables:** named only, and must be known `leadTemplateVars` keys. Wasi's 400 (`invalid_template_body`, `params_mismatch`) is shown to the user.
- **Wasi unreachable on save:** the template is kept in Zeedra as a draft, marked "not submitted", with a retry button.
- **Templates paused or disabled** by Meta for quality: sends using them are blocked before calling Wasi, and the flows that use them are flagged.
- **A template deleted in WhatsApp Manager:** the sync marks it missing.

## Acceptance criteria
- AC1: Creating a template submits the right body and examples; it is stored with `wasiTemplateId` and `pending`.
- AC2: A status webhook moves it to approved, or to rejected with the reason.
- AC3: Only approved templates are sent as templates; nurture warnings use the real status.
- AC4: Wasi's validation errors are shown, and the draft is kept.
- AC5: Sync imports existing templates without duplicating them.

## As built (2026-12-21)
- Schema: `MessageTemplate.wasiTemplateId`, `wasiStatus` (`pending|approved|rejected|paused|disabled|missing`; null = not submitted), `rejectionReason`. Migration `20261221040000_wasi_templates`.
- `src/lib/wasi-templates.ts`: `submitTemplate` (POST new / PUT submitted), `deleteWasiTemplate`, `applyTemplateStatus` (webhook), `syncTemplates`. Every call goes through `wasiRequest`; 401 → org `reconnect_needed`, 402 → `payment_needed`, unreadable key → `reconnect_needed`.
- Wasi name = `metaTemplateName` or the key, normalised (lowercase, digits, `_`). `en` → `en_US`; `UTILITY`/`MARKETING` → `Utility`/`Marketing`.
- `bodyParamExamples` come from `TEMPLATE_SAMPLE_VARS` (`src/lib/template-vars.ts`, shared with the editor preview). It covers every `leadTemplateVars` key plus the appointment, quotation and project extras. Unknown variables → 400 before anything is saved or sent.
- Routes: POST `/api/templates` saves, then submits. A failed submit returns the template with `wasiError` (not submitted); saving again retries. PATCH on a submitted template PUTs first and saves only if Wasi accepts, so Zeedra never holds text WhatsApp doesn't have. Category, language and WhatsApp name are locked after submitting (400). DELETE removes the template in Wasi first (404 counts as gone). New POST `/api/templates/sync` (`templates:manage`).
- Only orgs with `wasiStatus = connected` call Wasi. Orgs never on Wasi keep templates local. Orgs on Wasi that need attention save locally with a "not submitted" message.
- Webhook `message_template_status_update`: `data.event` (APPROVED, REJECTED, PAUSED, DISABLED, PENDING, REINSTATED→approved) is matched by `message_template_name` + `message_template_language` within the tenant, because the id there is Meta's, not Wasi's. `reason` is stored only for rejected (and never `NONE`). Other events and unknown templates: 200, recorded, nothing changes.
- Sync: matches by Wasi id, then by name + language. A linked template takes Wasi's body and category, since WhatsApp is the source of truth. Others are imported; the key comes from the name, with `_2`, `_3` on a clash. Authentication, body-less and malformed entries are skipped. Submitted templates no longer listed → `missing` and the id cleared, so the next save submits them again.
- Sending: `whatsapp.ts` sends a template only when `wasiStatus = approved`. Paused or disabled templates throw before the message is stored or sent.
- Nurture: `flowWarnings` takes `{key, wasiStatus}`, treats only approved as approved, and flags paused or disabled templates. The broadcast picker and flow editor show the real status.
- UI: status badge (Approved / In review / Rejected + Meta's reason / Paused / Disabled / Missing / Not submitted), "Sync from WhatsApp" (connected orgs only), and an inline error with the editor kept open on a failed submit. The editor locks category, language and WhatsApp name after submitting and warns that editing an approved template sends it back to review.
- **Changed from the design:** editing an approved template sets it to `pending` (Wasi's reported status), so Zeedra sends it as free text until it's approved again. "The old text keeps sending" is not relied on.
- Review fixes (2026-12-21):
  - Connecting runs `syncTemplates` once, after the token exchange. A failure is logged and never fails the connect.
  - PATCH validates variables only when the text or WhatsApp name changes, or when a submit will happen, so old templates can still be deactivated or renamed.
  - Sync follows `next_cursor`, `next`, `paging.next` and `paging.cursors.after`, plus `has_more` + `cursor`. It follows same-host `/api/v1/templates` links only, stops on a repeat, and reads at most 20 pages. It marks templates `missing` only when the whole list was read.
  - Sync links by name only when the text is identical, so a local draft is never overwritten; otherwise Wasi's copy is imported as `<name>_2`. Imports Zeedra can't fill (`{{1}}`, unknown names) arrive inactive, and the list shows why.
  - Deleting a submitted template while the org needs attention → 409.
  - The webhook updates linked templates only. With no language and several matches it changes nothing.
  - Paused/disabled: `templateBlockedReason` → `ApiError(400)` from `sendWhatsApp` (manual send answers 400). Broadcast create refuses it. A running broadcast is held while its template is paused, and cancelled with a notification to its creator when disabled.
- **Unverified Wasi behaviour:** the list wrapper (a bare array, `{templates}` and `{data}` are all accepted); `details` item shape (strings or `{message}`); no rejection reason on GET (kept from the webhook); POST/PUT response carries `id`/`status`; the webhook's `message_template_language` is `en_US`-style.
