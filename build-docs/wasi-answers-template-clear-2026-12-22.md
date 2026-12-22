# Wasi's answer: editing and removing template parts (2026-12-22)

Answer to `wasi-question-template-clear-2026-12-22.md`.

- `PUT /api/v1/templates/{id}` replaces the whole template, on Meta and in Wasi. A field left out is removed, so every edit sends everything to keep.
- `body` is required on every edit (except Authentication). Name, category and language can't change. After an edit the status is `pending`; the old approved version keeps sending during review.
- To remove a part: leave it out, or send footer `""`, buttons `[]`, header `{"type":"NONE"}`. **`null` returns 400 `invalid_request`.**
- A media header needs the file on every edit: multipart `file` (JSON in `data`) or `headerMediaUrl`. A TEXT header needs its text.
- Reply and list after an edit: a removed part is `null`. A removed header is `header_type: null`, not `"NONE"`.
- `GET /api/v1/templates` rows: `header_type` (`TEXT`/`IMAGE`/`VIDEO`/`DOCUMENT` or null), `header_content` (header text or null; media headers have none), `footer_text` (or null), `buttons` (`[{type: QUICK_REPLY|URL|PHONE_NUMBER, text, url?, phone_number?}]` or null).

## What Zeedra changed
- Edits leave removed parts out (as before `fc03cab`); no `null` is sent.
- Sync reads `header_type` / `header_content` / `footer_text`; `null` clears the part locally, including `buttons: null`. The older `header` / `footer` shapes are still read.
