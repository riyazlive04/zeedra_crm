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
