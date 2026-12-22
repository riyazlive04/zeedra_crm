# T1 UI spec: Template builder

Companion to `template-builder.md` (the Contract there is the source of truth for every field and limit). Rewrites `TemplateEditor` in `settings-panels.tsx`.

## Design system used (nothing new unless named)
- `Modal` (`components/modal.tsx`), `Button` (primary/secondary/ghost), `Field` (`label`/`hint`/`error`), `Badge` + existing `statusBadge()`, `Segmented` (`form-controls.tsx`), classes `.input`, `.label`, `.chip`, `.card`; tokens `sun-*`, `slate-*`, `rose-*` (errors), `amber-*` (warnings).
- Preview colours copied from `whatsapp/thread.tsx`: chat bg `#efeae2` + its dot pattern, out-bubble `bg-[#d9fdd3] rounded-lg rounded-tr-none shadow-sm text-[13px]`.
- Icons (lucide-react): `Plus`, `Trash2`, `ChevronUp`, `ChevronDown`, `Reply`, `ExternalLink`, `Phone`, `Image`, `Video`, `FileText`, `Paperclip`, `Braces`, `AlertTriangle`. Only `Plus`/`Trash2` are imported today; the rest are new imports from the same package, not new deps.
- **Challenge: modal size.** `lg` = `sm:max-w-2xl` (672 px): two columns of ~300 px squeeze button rows and the preview. Use `size="xl"` (`max-w-4xl`, already exists). If `lg` must stay, preview goes below the form at all widths.
- **Small changes to existing components (unavoidable):**
  - `Segmented` toggles to `null` when the active option is clicked; header handler maps `null` → keep current value. Add `aria-pressed` to its buttons (benefits every user of it).
  - `Field` wraps children in `<label>`, so it can't wrap groups (segmented control, button rows). For groups use `<fieldset>` + `<legend className="label">` with the same hint/error markup as `Field`.

## 1. Layout
```
┌ New template ─────────────────────────────────────────── [x] ┐
│ [!] Wasi error alert (role=alert)              │ PREVIEW (sticky)
│ WhatsApp status: (Badge) reason                │ ┌ #efeae2 ──────────┐
│ ── Basics ──────────────────────────────────── │ │     ┌───────────┐ │
│ Name [______________]  Category [Utility ▾]    │ │     │*Header*   │ │
│ Language [English ▾]   WhatsApp name [______]  │ │     │Hi [Ravi], │ │
│ ▸ Advanced (key)                               │ │     │your offer │ │
│ ── Header ─────────────────────────────────── │ │     │[₹1,20,000]│ │
│ (None)(Text)(Image)(Video)(Document)           │ │     │footer grey│ │
│ [ header text ____________ ]   12/60           │ │     ├───────────┤ │
│ ── Body ───────────────────────────────────── │ │     │↩ Yes      │ │
│ [ textarea ...                    ] 120/1024   │ │     │↗ Website  │ │
│ [+ Add variable ▾]                             │ │     └───────────┘ │
│ Samples: name [Ravi]  offer_price* [______]    │ └───────────────────┘
│ ── Footer ──────── [__________] 0/60           │ Samples shown are only
│ ── Buttons (2/10) ─────────── [+ Add button ▾] │ for Meta's review.
│ ↩ Quick reply [Yes, call me] ▲▼ 🗑             │
│ ↗ Website [Visit] [https://…] ▲▼ 🗑            │
│ ☐ Active                                       │
├──────────────────────────────── [Delete]  [Cancel] [Save and submit] ┤
```
- Grid: `grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]`. Form column `space-y-5`; sections separated by `border-t border-slate-100 pt-4`, section title `text-sm font-semibold text-slate-900` + one-line `text-xs text-slate-500` description.
- Preview column: `lg:sticky lg:top-0 self-start` (sticks inside the modal's scrolling body).
- Below `lg`: preview hidden; a `Button variant="secondary" size="sm"` "Show preview" / "Hide preview" (`aria-expanded`) sits above the footer section and reveals the preview inline, below Buttons.

## 2. Sections
**Basics** (`grid grid-cols-2 gap-3`, 1 column below `sm`)
- Name (`Field`), Category (select: Utility / Marketing), Language (existing 9 options), WhatsApp name (only when `wasi`; mono `text-xs`; placeholder = key or auto key).
- "Advanced" disclosure: native `<details>`/`<summary className="text-xs text-slate-500 cursor-pointer">`. Inside: Key input, mono, placeholder = `templateKeyFromName(name)`. Disabled once saved.

**Header**
- `Segmented` options None / Text / Image / Video / Document. Default None.
- Text: `.input` + counter. Typing `{{` shows error immediately.
- Media: `.card`-style dashed drop zone (`border-dashed border-slate-300 rounded-lg p-4 text-center`), a `<input type="file">` with `accept` per type (`image/jpeg,image/png` | `video/mp4` | `application/pdf`), button "Choose file". Below: link `text-xs text-sun-700 underline` "or paste a public link" → reveals `Field` "Public link (https)". Choosing one clears the other.
- Client check before upload: size > 4 MB → error + auto-open link field. Type checked again by server (magic bytes).
- Saved file (`hasHeaderFile`): Image → 64 px thumbnail `<img src="/api/templates/[id]/header">` (rounded, border); Video/Document → `.chip` with icon + `headerMediaName`. Next to it: "Replace" (ghost xs, opens picker) and "Remove" (ghost xs, rose text). Remove = local state only until Save; if no link either, Save shows the "needs a file" error.
- New local file: same chip/thumbnail using an object URL (revoked on change/unmount).
- Switching type away from a media type keeps nothing; a confirm is not needed (nothing is lost until Save), but show hint "The saved file will be removed when you save."

**Body**
- `textarea.input min-h-[160px] text-sm` (not mono: users are non-technical). Counter right-aligned under it.
- "Add variable" `Button size="sm" variant="secondary"` with `Braces` icon → popover menu (`.card shadow-pop`, max-h 64, scroll): search box on top, built-ins listed as friendly label + mono `{{name}}` (e.g. "Customer name `{{name}}`"), last item "Custom variable…".
- Insert at the textarea's saved cursor (`selectionStart`), then restore focus and cursor after the inserted text.
- "Custom variable…" → inline input in the menu: "Name, like offer_price"; auto-lowercases spaces to `_`; must match `[a-z][a-z0-9_]*`; Enter inserts.
- Samples list (`Field` per variable, `grid sm:grid-cols-2 gap-2`), in body order, deduped:
  - Label = mono variable name; built-in → prefilled with `TEMPLATE_SAMPLE_VARS[v]`, hint "Filled in by Zeedra. Change if you like."; custom → label suffix `Badge tone="amber"` "Required", empty until typed.
  - A sample whose variable was deleted from the body is dropped on save (kept in state while typing, so undo works).
  - Empty state (no variables): `text-xs text-slate-500` "No variables yet. Use Add variable to personalise the message."
- Start/end rule: if trimmed body starts or ends with `{{…}}`, error under textarea (see copy). Explained because Meta rejects it.

**Footer**: single `.input`, counter /60, hint "Optional. Shown small and grey."

**Buttons**
- Header row: title "Buttons" + count `(n/10)` + "Add button" menu: Quick reply / Visit website / Call phone number. Disabled items show reason: "Limit reached (2)" for website, "(1)" for phone, all disabled at 10.
- Each button = row `rounded-lg border border-slate-200 p-3`: type icon + type label; fields `Text` (counter /25), plus `Website link` or `Phone number (with country code)`; at the right `ChevronUp`/`ChevronDown`/`Trash2` icon buttons (ghost xs).
- Grouping: new quick reply is inserted after the last quick reply; new link/phone after the last non-quick-reply. Up/down moves a row only within its group (arrows disabled at group edges). When both groups exist, one link above the list, "Put quick replies first" / "Put quick replies last", swaps the groups.
- Empty state: `text-xs text-slate-500` "No buttons. Add quick replies or a link so customers can respond in one tap."

## 3. Preview (`aria-hidden="true"`)
- Same bg as thread. Bubble `ml-auto max-w-[90%]`, out style; `whitespace-pre-wrap`; all text rendered as text (no HTML).
- Header: Text → `font-semibold` line; Image → object-URL/thumbnail img (`rounded-md aspect-[1.91/1] object-cover`) or grey placeholder box with `Image` icon; Video → dark box with `Video` icon; Document → `bg-white/60 rounded-md` row with `FileText` + filename or "Document".
- Body: samples substituted; each substituted value wrapped in `rounded bg-sun-100 px-0.5` (custom without sample shows `{{offer_price}}` in `bg-rose-100`). WhatsApp `*bold*`/`_italic_` not rendered (keep current behaviour).
- Footer: `text-[11px] text-slate-500 mt-1`. Time `10:30` `text-[10px] text-slate-500` right.
- Buttons: under the bubble, each a `bg-white rounded-lg shadow-sm text-[13px] text-sky-600 text-center py-2 mt-1` row with icon (`Reply`, `ExternalLink`, `Phone`). Over 3 buttons: first 2 + "☰ See all options" (like WhatsApp).
- Caption under preview: "Samples are only for Meta's review. Customers see real values."

## 4. Validation, errors, states
- Inline at the field (Field `error`, rose text) on blur and on Save; Save scrolls to and focuses the first invalid field. Server 400 messages map to field when they name it, else top alert.
- Top alert (existing `role="alert"` rose box) for Wasi errors (`wasiError`, `meta_template_rejected` reason, `template_name_taken`, Wasi down → "Saved in Zeedra, not submitted" + Save retries).
- Status line (existing): "WhatsApp status:" + `statusBadge`; rejected → reason in rose.
- Approved template whose body/header/footer/buttons changed → existing amber note.
- Locked after submit (`wasiTemplateId`): Category, Language, WhatsApp name (the display Name stays editable: lead decision, Meta only locks these) `disabled` with hint (existing copy). Key disabled once saved.
- Counters: `text-[11px] text-slate-400`, turn `text-rose-600` over the limit; input not hard-truncated (paste still visible), Save blocked.

## 5. Empty, loading, saving
- New template: body starts "Hi {{name}}, " (existing); header None; no buttons.
- Edit: all fields from props, no fetch; image thumbnail shows `Skeleton` (h-16 w-16) until loaded, filename chip on load error.
- Saving: primary Button `loading`; all inputs `disabled` via `<fieldset disabled>`; Cancel stays enabled.
- Save label: `wasi && !locked` → "Save and submit"; locked → "Save and resubmit" when content changed, else "Save"; no Wasi → "Save".

## 6. Accessibility
- Every input in `Field` (label wraps). Groups use `fieldset`/`legend`.
- Counters: `<span id="…-count" aria-live="polite">` read only at 80%+ of the limit; input `aria-describedby` = counter + hint/error id. Errors: `aria-invalid="true"`.
- Variable and Add-button menus: `button aria-haspopup="menu" aria-expanded`; `role="menu"`/`menuitem`; ↑/↓ moves, Enter selects, Esc closes and returns focus to the trigger (Esc must not close the Modal: `stopPropagation`).
- Reorder buttons: `aria-label="Move 'Yes, call me' up"`; after move, focus stays on the same control of the moved row; `aria-live` "Moved to position 2 of 3". Disabled at edges.
- Focus order: alert → Basics → Header → Body → variable menu → samples → Footer → Buttons → Active → footer actions. First field focused on open.
- Contrast: hint `text-slate-400` on white fails 4.5:1 for small text; use `text-slate-500` for new hints (Field hint unchanged elsewhere). Sky-600 on white for preview buttons is decorative (aria-hidden).
- Preview `aria-hidden`; everything it shows is already in the form.

## 7. Copy (Indian English, plain)
- Section titles/descriptions: "Basics" · "Header" "Optional. A title, photo, video or PDF on top." · "Message" "What the customer reads." · "Footer" · "Buttons" "Optional. Up to 10."
- Labels: "Template name", "Category", "Language", "WhatsApp name", "Advanced", "Key", "Header text", "Choose file", "or paste a public link", "Public link (https)", "Replace", "Remove", "Add variable", "Custom variable…", "Variable name", "Samples", "Footer text", "Add button", "Quick reply", "Visit website", "Call phone number", "Button text", "Website link", "Phone number", "Active".
- Hints: Key "Used inside Zeedra. Filled in from the name." · Samples "Example values Meta checks during review." · File "JPG or PNG up to 4 MB" / "MP4 up to 4 MB" / "PDF up to 4 MB" · Phone "With country code, like +91 98400 55500".
- Errors:
  - "Enter a template name." · "Header text is needed." · "Max 60 characters." / "Max 1024 characters." / "Max 25 characters." / "Max 200 characters."
  - "Variables aren't allowed in the header." / "…in the footer."
  - "Use a name, like {{offer_price}}, not {{1}}."
  - "The message can't start with a variable. Add a word before it, like "Hi {{name}}"." / "…can't end with a variable. Add a word or full stop after it."
  - "Add a sample for {{offer_price}}."
  - "Use small letters, numbers and _ only, starting with a letter."
  - "File is over 4 MB. Paste a public link instead." · "This isn't a JPG or PNG." (MP4 / PDF variants) · "Choose a file or paste a link."
  - "Link must start with https://" · "This link points to a private address." · "WhatsApp doesn't allow wa.me or whatsapp.com links."
  - "Enter the number with country code, 8–15 digits."
  - "Max 10 buttons." · "Max 2 website buttons." · "Max 1 phone button." · "Keep quick replies together."
  - Wasi: "That WhatsApp name is already used. Change it." · "Meta rejected this template: <reason>" · "Saved in Zeedra, not submitted to WhatsApp. Try Save again."
