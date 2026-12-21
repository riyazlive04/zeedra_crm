# F5: Template sync

## Purpose
Today "Meta approved" only means someone typed a name into the CRM, and variables are matched by position, so a wording mismatch puts the wrong values in customers' messages. With this feature, templates are created in the CRM, submitted to Meta, and their real status is synced back.

## Architecture
- **WASI endpoints:**
  - `GET /v1/tenants/{id}/templates`, a proxy for `GET /{waba}/message_templates`
  - `POST /v1/tenants/{id}/templates`, a proxy for `POST /{waba}/message_templates`
  - `DELETE /v1/tenants/{id}/templates/{name}`
  - `message_template_status_update` and `template_category_update` webhooks become `template.status` events.
- **CRM `MessageTemplate` (migration):** add `metaStatus` (`DRAFT`|`PENDING`|`APPROVED`|`REJECTED`|`PAUSED`|`DISABLED`), `metaTemplateId`, `rejectionReason`, `paramOrder` (string[]) and `examples` (JSON). The current `metaTemplateName` is kept.
- **Submission:**
  - The CRM body `Hi {{name}}, your {{kw}} kW…` is converted to Meta's positional form (`{{1}}`, `{{2}}`), and `paramOrder = ["name","kw"]` is stored.
  - Example values are required by Meta; they're taken from the sample data in `leadTemplateVars`.
  - Meta's named-parameter format, if it's still offered, will be checked at build time; the positional form plus the stored mapping works in every case.
- **Sending:** parameters are built from `paramOrder` instead of the order variables appear in the body. A template is used as a Meta template only when `metaStatus = APPROVED`.
- **Import:** a "Sync from Meta" button pulls templates the tenant already has. Their positional variables are shown so the tenant can map each one to a CRM variable.
- **UI:**
  - The badge shows the real status, and the rejection reason when there is one.
  - The nurture and broadcast warnings (`flowWarnings`, `nurture-home.tsx`) check `metaStatus`.

## Impact map
- `prisma/schema.prisma` and a migration.
- `src/app/api/templates/*` and `schema.ts`.
- `src/components/settings/settings-panels.tsx` (template editor).
- `src/lib/whatsapp.ts` (parameters).
- `src/lib/nurture/types.ts` (`flowWarnings`), `nurture-home.tsx` and `flow-editor.tsx` (checks for an approved template).
- Seed data (`prisma/seed.ts`).
- Tests: nurture, engine, and the new `tests/template-sync.test.ts`.

## Edge cases and failure modes
- **Name rules:** Meta allows only lowercase letters, digits and `_`; the CRM normalises the name and checks it's unique per WABA.
- **Body with variables at the very start or end, or next to each other** (Meta rejects these): checked before submitting, with a clear message.
- **Unknown variables:** must be one of the `leadTemplateVars` keys.
- **Editing an approved template** resubmits it and sets it back to `PENDING`. Until then, sends keep using the last approved version; that body is stored as `approvedBody`.
- **Meta recategorises a template** (for example UTILITY → MARKETING): `template_category_update` updates the category and notifies the owner, since pricing changes.
- **Template paused or disabled for low quality:** sends using it are blocked before reaching Meta, with a clear error, and the flows that use it are flagged.
- **Language mismatch:** `language` is sent exactly as Meta stores it (for example `en_US` and `en` are different).

## Acceptance criteria
- AC1: Submitting converts named variables to positional ones, stores `paramOrder`, and sets `PENDING`.
- AC2: A `template.status` APPROVED event sets `APPROVED`; REJECTED stores the reason.
- AC3: Sending an approved template orders parameters by `paramOrder` even when the CRM body was reordered later.
- AC4: A template that isn't approved is never sent as a Meta template; the nurture warnings check `metaStatus`.
- AC5: Invalid bodies (unknown variable, variable at the start or end, adjacent variables) are rejected before reaching Meta.
- AC6: Manual: create a template in the CRM and it appears in WhatsApp Manager as pending. This doubles as App Review video 2.
