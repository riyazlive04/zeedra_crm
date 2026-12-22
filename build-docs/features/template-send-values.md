# T2: Send templates with custom values (inbox and lead page)

## Purpose
A template with custom variables (e.g. `{{offer_price}}`) can't be sent unless someone supplies the value. Today a missing value silently goes out as `-`.

## Architecture
- **Picking a template** in the thread (`thread.tsx`) that has custom variables opens a small form, with:
  - one labelled field per custom variable, its sample as the placeholder;
  - a read-only preview: typed values filled in; Zeedra's own variables stay as `{{name}}` (the server fills them from the lead). *As built:* no extra call to fetch the lead's values for the preview.
- **`POST /api/whatsapp`** `send` accepts `params: {variable: value}` (strings, each ≤500, trimmed).
- **`sendWhatsApp`** merges the values: lead variables from `leadTemplateVars` first, then the typed `params` for custom variables. Typed values may not override Zeedra's own variables.
- **A shared check `missingTemplateValues(template, values)`** blocks the send before calling Wasi. The `-` fallback is removed for all variables:
  - Zeedra's own variables with no data for this lead (e.g. no `kw` yet) are listed, with a link to the lead.
- **The stored message** is the rendered header text + body + footer, with button labels listed, so the thread shows what the customer saw. *As built:* `*Header*`, body, footer and `[Button] [Button]`, separated by blank lines.
- *As built:* values the lead supplies (an address on two lines) are put on one line for Meta instead of being refused; only typed values are refused. A paused or disabled template reports that first, before any missing value.

## Impact map
- `src/components/whatsapp/thread.tsx` (template select → values form).
- `src/app/api/whatsapp/route.ts` (schema), `src/lib/whatsapp.ts` (merge, check, no `-`).
- Lead page thread: the same component.
- Everything that calls `sendWhatsApp` with a template also gets the stricter check:
  - automation engine, nurture engine, broadcasts, quotations, appointments;
  - so T2's change to `-` is guarded by T3's pickers. Until T3, those pickers only offer templates without custom variables.
- **What could break:** a template using `{{kw}}` sent to a lead with no estimate used to go out with `-`. Now it is refused, with the reason. That is intended, but automated sends then log a failed step instead of a bad message. Recorded as a decision.

## Edge cases and failure modes
- **Values:**
  - Empty or whitespace value → field error; nothing sent.
  - Value with newlines or more than 4 consecutive spaces → refused, since Meta rejects those in parameters.
  - Value over 500 characters → refused.
  - Extra keys not in the template → ignored, never sent (Wasi would answer `params_mismatch`).
- **Template state:** not approved → the existing W4 message; the form doesn't open.
- **Double click on send** → one request (button disabled while sending). Wasi's 202 "queued" → not resent (W4).
- **Permissions:** `whatsapp:send` plus lead scope, as today.
- **Accessibility:** the form is a labelled dialog, focus moves to the first field, and Esc closes it.

## Acceptance criteria
1. AC1: sending a template with `{{offer_price}}` from the inbox asks for it. Wasi receives `params` with the typed value and the lead's `name`.
2. AC2: an empty custom value, or a lead missing `kw` for a `{{kw}}` template, is refused with a message naming the variable, and Wasi is not called.
3. AC3: an extra param key is dropped; a typed value for `name` doesn't override the lead's name.
4. AC4: the thread shows the header, body with values, footer and button labels of the sent template.
5. AC5: templates without custom variables still send in one click (regression).
