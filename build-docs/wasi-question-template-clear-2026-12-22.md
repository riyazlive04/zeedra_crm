# Question for Wasi: removing a template's footer, buttons or header on edit (2026-12-22)

## Context
- Zeedra edits a submitted template with `PUT /api/v1/templates/{id}`, sending `body`, `bodyParamExamples` and, when set, `header`, `footer` and `buttons` (the same shapes as `POST`).
- Your answers (2.4) say `PUT` returns the full template and sets `status` to `pending`. They don't say whether `PUT` replaces the whole template or only the fields it receives.
- Today, when a user removes the footer, buttons or header, Zeedra sends:
  ```json
  { "body": "Hi {{name}}, …", "bodyParamExamples": { "name": "Ravi" }, "header": null, "footer": null, "buttons": [] }
  ```
  If your reply still has the removed part, Zeedra warns the user that WhatsApp kept it.

## Questions
1. Is `PUT` a full replace or a merge? If a field is left out, is it removed or kept as it was?
2. What is the supported way to remove each part?
   - Footer: `null`, `""`, or leave it out?
   - Buttons: `[]`, `null`, or leave it out?
   - Header: `null`, `{ "type": "NONE" }`, or leave it out?
3. Does the request above work as it is, or does it return an error? If it returns an error, please give the code and message.
4. After such an edit, does your `PUT` reply, and later `GET /api/v1/templates`, show the part as removed (`null` or `[]`), or leave the field out?
5. To confirm the shapes Zeedra reads at sync: in `GET /api/v1/templates`, is `header` always `{ "type": "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT", "text"?: string }`, and is each button `{ "type": "QUICK_REPLY" | "URL" | "PHONE_NUMBER", "text", "url"?, "phone_number"? }`, in the same letter case as `POST`?

## Why Zeedra asks
- A user who removes a footer or a button in Zeedra expects it gone from WhatsApp after review. If it silently stays, customers get messages with a button that no longer makes sense.
- Zeedra wants to send exactly what you support, instead of guessing and warning afterwards.
