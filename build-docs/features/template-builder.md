# T1: Template builder

## Purpose
Templates in Zeedra could only hold a body with Zeedra's own variables, and users had to type a key they didn't understand. Meta's WhatsApp Manager lets them add a header, a footer, buttons and their own variables with sample values. Users expect the same here.

## Architecture
- **`MessageTemplate` gains** (one migration; all nullable or defaulted, so existing rows stay valid):
  - `headerType` (`NONE`|`TEXT`|`IMAGE`|`VIDEO`|`DOCUMENT`, default `NONE`) and `headerText` (≤60).
  - Header file, needed again on every Wasi edit: `headerMediaData` (Bytes, ≤4 MB), `headerMediaMime`, `headerMediaName`, or `headerMediaUrl` (public `https`, for larger files).
  - `footer` (≤60).
  - `buttons` (Json: `[{type: QUICK_REPLY|URL|PHONE_NUMBER, text ≤25, url?, phone?}]`, ≤10).
  - `paramExamples` (Json: `{variable: sample}`).
- **Variables:** any `{{snake_case}}` name. Zeedra's own variables (`TEMPLATE_SAMPLE_VARS`) get their sample filled in automatically and stay editable. Every other variable needs a sample typed by the user. `templateVariables()` stays the one parser.
- **Key:** made from the name when left empty (`templateKeyFromName`, `_2`, `_3` for duplicates), as in the paused change.
- **API:**
  - `POST /api/templates` and `PATCH /api/templates/[id]` accept the new fields as JSON.
  - The header file is sent as multipart (`data` + `file`).
  - Validation in `templates/schema.ts` mirrors Wasi's rules, so most mistakes show before submitting.
- **Wasi submit (`lib/wasi-templates.ts`):**
  - Sends `header`, `footer`, `buttons` and `bodyParamExamples` (from `paramExamples`).
  - For a media header, it uses multipart with the stored file, or `headerMediaUrl`. On edit, it always sends the file again.
- **Sync from Wasi:**
  - Imports header, footer, buttons and examples.
  - A template with only named variables is now active.
  - Positional `{{1}}` templates stay inactive, as today.
- **Editor (`settings-panels.tsx`):**
  - Sections: Basics, Header, Body ("Add variable" + one sample field per variable), Footer, Buttons (add, remove, reorder), and a WhatsApp-style preview with samples filled in.
  - Name, category and language stay locked after submitting (Meta's rule).

## Impact map
- `prisma/schema.prisma` and a migration (Postgres in production: the migration only adds columns, written with `IF NOT EXISTS`).
- `src/app/api/templates/{route,schema,[id]/route,sync/route}.ts`.
- `src/lib/wasi-templates.ts` (submit, sync), `src/lib/text.ts` (`templateKeyFromName`).
- `settings-panels.tsx` TemplateEditor and its list (header and button badges).
- `src/lib/whatsapp.ts` `sendWhatsApp`: it reads templates. Here T1 only stops the `-` fallback for custom variables (T2 adds the values). Rendering the stored message also shows the header text, footer and buttons.
- Nurture, automation, broadcast and quotation pickers: hide templates with custom variables until T3 (`customVariables(t)` helper).
- `tests/wasi-templates.test.ts`, `tests/wasi-e2e.test.ts` (fake Wasi now gets header, footer and buttons).
- **What could break:**
  - Existing templates: they have no header, footer or buttons, so they submit exactly as today. Covered by a regression test on the request body.
  - The thread: it shows the stored body only, so no change.

## Edge cases and failure modes
- **Variables:**
  - Variable at the very start or end of the body → refused with Meta's rule explained.
  - A variable with no sample → refused before Wasi is called.
  - A sample over 200 characters → refused.
  - `{{1}}` → "Use a name, like {{offer_price}}".
- **Header:**
  - Header file of the wrong type: checked by magic bytes, not the browser's type. Image = JPEG/PNG, video = MP4, document = PDF.
  - Header file over 4 MB → asks for a public link.
  - The link must be `https` and must not point to a private network address (SSRF: Wasi downloads it, but Zeedra also validates the format).
- **Buttons:**
  - URL button with wa.me or whatsapp.com → refused (Meta blocks them).
  - URL must be `https`; phone must be digits with a country code.
  - More than 10 buttons, or more than 3 quick replies mixed with link buttons → refused, following Meta's grouping rule.
- **Editing:**
  - Editing an approved template sends it back to review. The old version keeps sending (Wasi), and the editor says so, as today.
  - Media header edit without a file and none stored → `header_media_required` explained.
- **Wasi errors:**
  - Wasi down on save → kept as "not submitted" with retry (W5 behaviour).
  - `meta_template_rejected` → Meta's reason is shown.
  - `template_name_taken` → "That WhatsApp name is used; change it".
- **Security and access:**
  - Header files are stored per organisation and served only through the authenticated template route. Preview images come from a local object URL.
  - All builder text is rendered as text, never HTML.
- **Accessibility:** every field labelled; button rows usable by keyboard; preview marked `aria-hidden` with the text also in the form.

## Acceptance criteria
1. AC1: a template with a text header, a body with `{{name}}` and `{{offer_price}}` (sample "₹1,20,000"), a footer and one URL + one quick-reply button is saved and submitted. Wasi receives `header`, `footer`, `buttons` and `bodyParamExamples` with both samples.
2. AC2: an image header uploaded with the template reaches Wasi as multipart. Editing the template sends the file again.
3. AC3: a missing sample, `{{1}}`, a variable at the start or end, an 11th button, a wa.me link or a non-image file in an image header are each refused with a clear message, and Wasi is not called.
4. AC4: leaving Key empty stores `templateKeyFromName(name)`, with `_2` for duplicates, and a typed key still works (409 on duplicate).
5. AC5: an existing body-only template submits a byte-identical request to before (regression).
6. AC6: sync imports a Wasi template with a header, buttons and custom named variables as active, with its samples. A `{{1}}` template stays inactive.
7. AC7: the editor preview shows header, body with samples, footer and buttons, and updates as the user types (checked in the browser).

## Contract (shared by backend, UI and tests)
**Model** (`MessageTemplate` additions):
- `headerType String @default("NONE")`, `headerText String?`
- `headerMediaData Bytes?`, `headerMediaMime String?`, `headerMediaName String?`, `headerMediaUrl String?`
- `footer String?`, `buttons Json?`, `paramExamples Json?`
- Migration `20261222010000_template_builder`: hand-written Postgres SQL, `ADD COLUMN IF NOT EXISTS`. Local SQLite and tests use `db push`.

**`POST /api/templates` and `PATCH /api/templates/[id]`:**
- JSON, or `multipart/form-data` with a `data` part (the same JSON as a string) and a `file` part (header file).
- Fields: `key?`, `name`, `category`, `metaTemplateName?`, `language`, `body`, `active`, plus:
  - `headerType`: `NONE`|`TEXT`|`IMAGE`|`VIDEO`|`DOCUMENT`; default `NONE`.
  - `headerText`: ≤60, required only for `TEXT`, no `{{…}}`.
  - `headerMediaUrl`: `https`, no private or loopback host. For a media header, either a file is stored or this link is given.
  - `footer`: ≤60 or null, no `{{…}}`.
  - `buttons`: ≤10 items, each one of:
    - `{type:"QUICK_REPLY", text}`
    - `{type:"URL", text, url}`: `https`; not wa.me or whatsapp.com.
    - `{type:"PHONE_NUMBER", text, phone}`: `+` or digits, 8–15 digits with country code.
    - `text` ≤25 on all. Limits: ≤2 URL, ≤1 PHONE_NUMBER; quick replies are next to each other (one group).
  - `paramExamples`: `{variable: sample}`, each sample a non-empty trimmed string ≤200.
- **File:** ≤4 MB (else 400 telling the user to use a link). Type checked by magic bytes: IMAGE = JPEG/PNG, VIDEO = MP4 (`ftyp` at byte 4), DOCUMENT = PDF (`%PDF`). It must match `headerType`.
- **Body rules:**
  - Variables match `{{name}}` with `name` = `[A-Za-z][A-Za-z0-9_]*`.
  - Numbered `{{1}}` → 400.
  - The trimmed body must not start or end with a variable.
  - Every variable not in `TEMPLATE_SAMPLE_VARS` needs a sample in `paramExamples`. Zeedra's own variables may have one (it overrides the built-in sample).
- **Errors:** every rule violation → 400 with a plain message naming the field, before Wasi is called and before anything is stored.
- **Responses:**
  - Never include `headerMediaData`; they add `hasHeaderFile: boolean`. The same applies to `GET /api/templates`.
  - `wasiError` as today.
- **Clearing the header:** `PATCH` with `headerType:"NONE"` (or `TEXT`) clears the stored file and URL.

**`GET /api/templates/[id]/header`:** the stored file. Needs `templates:manage` and the same organisation; `nosniff`; JPEG/PNG inline, anything else as an attachment; `no-store`. 404 if there is no file.

**Wasi submit:**
- JSON `{name, category, language, body, bodyParamExamples}`, plus, only when set:
  - `header: {type, text?}` (type ≠ NONE);
  - `footer`;
  - `buttons`: Wasi shape `{type, text, url}` / `{type, text, phone_number}`;
  - `headerMediaUrl`.
- With a stored file: multipart `data` + `file`.
- A body-only template sends exactly the same request as before.
- `bodyParamExamples` = for each body variable, `paramExamples[v]` ?? `TEMPLATE_SAMPLE_VARS[v]`.
- `PUT` re-sends the file or link every time.

**Helpers:** `customVariables(body)` = body variables not in `TEMPLATE_SAMPLE_VARS`, exported from `src/lib/template-vars.ts`. The automation, nurture and broadcast pickers and their save APIs refuse templates with custom variables until T3: 400 "This template has its own variables; it can be sent from the inbox only for now".

**Sending (T1 part):** in `sendWhatsApp`, a custom variable with no value throws `Template "<key>" needs a value for {{v}}`, and Wasi is not called. Zeedra's own variables keep today's `-` until T2.

**Sync:**
- Imports `header` (type and text), `footer`, `buttons` and `bodyParamExamples` → `paramExamples`.
- Active unless the body has numbered variables. Custom named variables are fine now.
